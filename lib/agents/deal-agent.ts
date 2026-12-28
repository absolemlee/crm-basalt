import { prismadb } from "@/lib/prisma";
import { searchDocuments } from "@/lib/document-rag";
import { getAiSdkModel, logAiUsage } from "@/lib/varuni";
import { generateText } from "ai";
import { approvalPayload, interpretModelActions, mayDecideDeal, supportedApproval } from "@/lib/agents/deal-policy";
import { isObjectId, type ScopedActor } from "@/lib/tenant-policy";
import { systemLogger } from "@/lib/logger";

// ─── Tool Definitions ────────────────────────────────────────────────────────

/**
 * Tools the deal agent can invoke. Each tool has:
 * - requiresHuman: if true, action is PROPOSED (needs approval), not executed
 * - execute: the function that runs when approved/auto-executed
 */

interface DealContext {
  opportunityId: string;
  campaignId?: string;
  accountId: string;
  contactId?: string;
  leadId?: string;
  teamId: string;
  userId: string;
  replySnippet?: string;
  documentIds?: string[];
}

interface AgentAction {
  actionType: string;
  requiresHuman?: boolean;
  payload: Record<string, any>;
  reasoning: string;
}

// Actions that ALWAYS require human approval (financial/legal implications)
const HUMAN_REQUIRED_ACTIONS = new Set([
  "SEND_QUOTE",
  "GENERATE_CONTRACT",
  "CREATE_INVOICE",
  "APPROVE_ENTITLEMENT",
]);

// ─── Deal Agent Core ─────────────────────────────────────────────────────────

/**
 * Process an opportunity through the AI deal agent.
 * The agent analyzes the context (reply, documents, account data) and
 * proposes/executes the next best action(s).
 *
 * Guardrails:
 * - Financial actions always require human approval
 * - All actions are logged in crm_Agentic_Actions
 * - The agent cannot make commitments not in campaign documents
 */
export async function processDealWithAgent(ctx: DealContext): Promise<{
  actions: Array<{ id: string; type: string; status: string; reasoning: string }>;
}> {
  const results: Array<{ id: string; type: string; status: string; reasoning: string }> = [];

  try {
    // ─── 1. Gather context ─────────────────────────────────────────────
    if (!isObjectId(ctx.teamId) || !isObjectId(ctx.userId)) return { actions: [] };
    const [opportunity, account, contact, recentActivities, documentChunks] =
      await Promise.all([
        prismadb.crm_Opportunities.findUnique({
          where: { id: ctx.opportunityId, team_id: ctx.teamId, account: ctx.accountId },
          select: { id: true, name: true, status: true, description: true },
        }),
        prismadb.crm_Accounts.findUnique({
          where: { id: ctx.accountId, team_id: ctx.teamId },
          select: { id: true, name: true, industry: true, website: true, description: true },
        }),
        ctx.contactId
          ? prismadb.crm_Contacts.findFirst({
              where: { id: ctx.contactId, team_id: ctx.teamId },
              select: { id: true, first_name: true, last_name: true, email: true, position: true },
            })
          : null,
        ctx.leadId ? prismadb.crm_Lead_Activities.findMany({
          where: { lead: ctx.leadId, assigned_lead: { is: { team_id: ctx.teamId } } },
          orderBy: { createdAt: "desc" },
          take: 10,
          select: { type: true, metadata: true, createdAt: true },
        }) : [],
        // RAG: search campaign documents for relevant context
        ctx.documentIds && ctx.documentIds.length > 0
          ? searchDocuments(ctx.replySnippet || "pricing features terms", {
              documentIds: ctx.documentIds,
              teamId: ctx.teamId,
              userId: ctx.userId,
              topK: 5,
            })
          : [],
      ]);

    if (!opportunity || !account) {
      systemLogger.warn(
        `[DEAL_AGENT] Missing opportunity or account: opp=${ctx.opportunityId}, acct=${ctx.accountId}`
      );
      return { actions: [] };
    }

    // ─── 2. Build agent prompt ─────────────────────────────────────────
    const documentContext = documentChunks.length > 0
      ? [
          "\n--- CAMPAIGN DOCUMENTS (RAG) ---",
          ...documentChunks.map(
            (c: any, i: number) => `[Doc ${i + 1}: ${c.documentName}] ${c.content}`
          ),
          "--- END DOCUMENTS ---\n",
        ].join("\n")
      : "\n(No campaign documents attached)\n";

    const activitySummary = recentActivities
      .map(
        (a: any) =>
          `${a.type} at ${new Date(a.createdAt).toLocaleDateString()}: ${JSON.stringify(a.metadata || {}).substring(0, 200)}`
      )
      .join("\n");

    const systemPrompt = [
      "You are an autonomous CRM deal agent. Your job is to analyze the current deal context",
      "and decide the next best action(s) to advance the opportunity toward closing.",
      "",
      "AVAILABLE ACTIONS (choose one or more):",
      "- SEND_QUOTE: Create a quote with specific line items (REQUIRES HUMAN APPROVAL)",
      "- CREATE_INVOICE: Create an invoice for accepted work (REQUIRES HUMAN APPROVAL)",
      "- APPROVE_ENTITLEMENT: Activate entitlements for the account (REQUIRES HUMAN APPROVAL)",
      "- MOVE_STAGE: Move the opportunity to a different pipeline stage",
      "- ESCALATE_HUMAN: Flag this deal for manual intervention",
      "",
      "RULES:",
      "1. NEVER propose actions not supported by the campaign documents",
      "2. NEVER propose pricing below what's in the documents",
      "3. For financial actions, provide detailed line items in the payload",
      "4. Always explain your reasoning",
      "5. If the reply is ambiguous, ESCALATE_HUMAN",
      "",
      "Respond with a JSON array of actions. Each action has:",
      '{ "actionType": "...", "payload": {...}, "reasoning": "..." }',
    ].join("\n");

    const userPrompt = [
      `OPPORTUNITY: ${opportunity.name} (${opportunity.status})`,
      `ACCOUNT: ${account.name}`,
      `CONTACT: ${contact ? `${contact.first_name} ${contact.last_name} (${contact.position || "N/A"})` : "Unknown"}`,
      "",
      "LATEST REPLY:",
      ctx.replySnippet || "(No reply to analyze)",
      "",
      "RECENT ACTIVITY:",
      activitySummary || "(No recent activity)",
      "",
      documentContext,
      "",
      "Based on this context, what action(s) should be taken next?",
    ].join("\n");

    // ─── 3. Call AI ────────────────────────────────────────────────────
    const { model, modelId, teamId: resolvedTeamId } = await getAiSdkModel({ userId: ctx.userId, teamId: ctx.teamId }, "deal_agent");
    if (!model || resolvedTeamId !== ctx.teamId) {
      systemLogger.warn("[DEAL_AGENT] No AI model available");
      return { actions: [] };
    }

    const { text: rawResponse, usage } = await generateText({
      model,
      system: systemPrompt,
      prompt: userPrompt,
    });

    await logAiUsage({
      teamId: resolvedTeamId,
      userId: ctx.userId,
      service: "deal_agent" as any,
      model: modelId || "unknown",
      usage: {
        promptTokens: (usage as any)?.promptTokens || 0,
        completionTokens: (usage as any)?.completionTokens || 0,
      },
      description: `Deal agent for opportunity ${ctx.opportunityId}`,
    });

    // ─── 4. Parse agent output ─────────────────────────────────────────
    let proposedActions: AgentAction[] = [];
    try {
      if (rawResponse.length > 100000) throw new Error("Action response too large");
      proposedActions = interpretModelActions(rawResponse);
    } catch (parseErr) {
      systemLogger.warn("[DEAL_AGENT] Invalid model action schema");
      // Fallback: escalate to human
      proposedActions = [{
        actionType: "ESCALATE_HUMAN",
        requiresHuman: false,
        payload: { reason: "AI response could not be parsed" },
        reasoning: "The AI output was not parseable. Escalating to human for review.",
      }];
    }

    // ─── 5. Create action records ──────────────────────────────────────
    for (const action of proposedActions) {
      const requiresHuman =
        HUMAN_REQUIRED_ACTIONS.has(action.actionType) || !!action.requiresHuman ||
        !["MOVE_STAGE", "ESCALATE_HUMAN"].includes(action.actionType);

      const record = await prismadb.crm_Agentic_Actions.create({
        data: {
          campaign_id: ctx.campaignId,
          opportunity_id: ctx.opportunityId,
          contact_id: ctx.contactId,
          account_id: ctx.accountId,
          action_type: action.actionType,
          status: "PROPOSED",
          payload: action.payload as any,
          reasoning: action.reasoning,
          requires_human: requiresHuman,
          team_id: ctx.teamId,
        },
      });

      let status = "PROPOSED";
      if (!requiresHuman) {
        try {
          status = await prismadb.$transaction(async (tx: any) => {
            const claimed = await tx.crm_Agentic_Actions.updateMany({
              where: { id: record.id, team_id: ctx.teamId, status: "PROPOSED", requires_human: false },
              data: { status: "APPROVED" },
            });
            if (claimed.count !== 1) throw Error("Action claim lost");
            await executeAction(tx, action.actionType, action.payload, ctx);
            const completed = await tx.crm_Agentic_Actions.updateMany({
              where: { id: record.id, team_id: ctx.teamId, status: "APPROVED", requires_human: false },
              data: { status: "EXECUTED", executed_at: new Date() },
            });
            if (completed.count !== 1) throw Error("Action completion lost");
            return "EXECUTED";
          });
        } catch {
          await prismadb.crm_Agentic_Actions.updateMany({
            where: { id: record.id, team_id: ctx.teamId, status: "PROPOSED", requires_human: false },
            data: { status: "REJECTED", result: { error: "Automatic action failed" } },
          });
          const current = await prismadb.crm_Agentic_Actions.findFirst({where:{id:record.id,team_id:ctx.teamId},select:{status:true}});
          status = current?.status || "UNKNOWN";
        }
      }
      results.push({ id: record.id, type: action.actionType, status, reasoning: action.reasoning });
    }

    return { actions: results };
  } catch (err: any) {
    systemLogger.error(`[DEAL_AGENT] Failed: ${err?.message}`);
    return { actions: results };
  }
}

// ─── Action Execution ────────────────────────────────────────────────────────

/**
 * Execute a non-human-required action immediately.
 * Human-required actions go through the approval workflow.
 */
async function executeAction(
  tx: any,
  actionType: string,
  payload: Record<string, any>,
  ctx: DealContext
): Promise<void> {
  switch (actionType) {
    case "MOVE_STAGE": {
      if (!["ACTIVE", "INACTIVE", "PENDING", "CLOSED"].includes(payload.stage)) throw new Error("Invalid stage");
      const changed = await tx.crm_Opportunities.updateMany({
        where: { id: ctx.opportunityId, team_id: ctx.teamId },
        data: { status: payload.stage },
      });
      if (changed.count !== 1) throw new Error("Opportunity not found");
      break;
    }
    case "ESCALATE_HUMAN": {
      if (!ctx.leadId) throw new Error("Missing lead for escalation");
      const lead = await tx.crm_Leads.findFirst({ where: { id: ctx.leadId, team_id: ctx.teamId }, select: { id: true } });
      if (!lead) throw new Error("Lead not found");
      await tx.crm_Lead_Activities.create({
        data: { lead: lead.id, user: ctx.userId, type: "agent_escalation",
          metadata: { reason: payload.reason || "Agent escalated to human", opportunityId: ctx.opportunityId } },
      });
      break;
    }
    default:
      // Outbound follow-up, attachments and unsupported operations remain proposals;
      // never claim execution or contact a network service implicitly.
      throw new Error("Action requires explicit review");
  }
}

// ─── Approval Execution ──────────────────────────────────────────────────────

/**
 * Execute a previously-proposed action after human approval.
 * Called from the approval API endpoint.
 */
type DecisionResult = { success: boolean; httpStatus: number; error?: string; status?: string };
const decisionError = (httpStatus: number, error: string): DecisionResult => ({ success: false, httpStatus, error });

/** Approve only the stored, validated proposal using atomic same-tenant writes. */
export async function executeApprovedAction(actionId: string, actor: ScopedActor): Promise<DecisionResult> {
  if (!mayDecideDeal(actor)) return decisionError(403, "Forbidden");
  if (!isObjectId(actionId)) return decisionError(400, "Invalid action ID");
  try {
    return await prismadb.$transaction(async (tx: any): Promise<DecisionResult> => {
      const action = await tx.crm_Agentic_Actions.findFirst({
        where: { id: actionId, team_id: actor.teamId },
      });
      if (!action) return decisionError(404, "Action not found");
      if (action.status !== "PROPOSED" || !action.requires_human) return decisionError(409, "Action not pending approval");
      if (!supportedApproval(action.action_type)) return decisionError(422, "Action has no approved executor");
      if (!isObjectId(action.opportunity_id) || !isObjectId(action.account_id)) return decisionError(422, "Incomplete action context");

      const [opp, account, contact] = await Promise.all([
        tx.crm_Opportunities.findFirst({
          where: { id: action.opportunity_id, team_id: actor.teamId, account: action.account_id },
          select: { id: true, contact: true },
        }),
        tx.crm_Accounts.findFirst({ where: { id: action.account_id, team_id: actor.teamId }, select: { id: true, name: true, email: true } }),
        action.contact_id ? tx.crm_Contacts.findFirst({ where: { id: action.contact_id, team_id: actor.teamId }, select: { id: true, email: true } }) : null,
      ]);
      if (!opp || !account || (action.contact_id && (!contact || opp.contact !== action.contact_id))) {
        return decisionError(404, "Action context not found");
      }

      let parsed: ReturnType<typeof approvalPayload>;
      try { parsed = approvalPayload(action.action_type, action.payload); }
      catch { return decisionError(422, "Stored proposal is invalid"); }

      // Compare-and-set inside the same transaction as the record creation.
      const claim = await tx.crm_Agentic_Actions.updateMany({
        where: { id: actionId, team_id: actor.teamId, status: "PROPOSED", requires_human: true },
        data: { status: "APPROVED", approved_by: actor.userId, approved_at: new Date() },
      });
      if (claim.count !== 1) return decisionError(409, "Action not pending approval");

      let created: { id: string };
      if (parsed.kind === "SEND_QUOTE") {
        const payload = parsed.value;
        created = await tx.crm_Quotes.create({ data: {
          title: payload.title || `Quote for ${opp.id}`, quoteNumber: `Q-${actionId}`, status: "DRAFT",
          totalAmount: parsed.total, notes: payload.notes, accountId: account.id,
          contactId: contact?.id, opportunityId: opp.id, createdBy: actor.userId, team_id: actor.teamId,
          items: { create: payload.lineItems.map(item => ({
            name: item.name, description: item.description, quantity: item.quantity, unitPrice: item.unitPrice,
            totalPrice: Math.round(item.unitPrice * 100) * item.quantity / 100,
          })) },
        }, select: { id: true } });
      } else if (parsed.kind === "CREATE_INVOICE") {
        const payload = parsed.value;
        created = await tx.invoices.create({ data: {
          invoice_number: `INV-${actionId}`, invoice_amount: payload.amount.toFixed(2), invoice_type: "outgoing",
          description: payload.description || "Drafted from approved deal proposal",
          partner: account.name, partner_email: contact?.email || account.email || "",
          invoice_file_mimeType: "application/pdf", invoice_file_url: "", status: "DRAFT", payment_status: "UNPAID",
          team_id: actor.teamId, assigned_account_id: account.id, assigned_user_id: actor.userId, opportunityIDs: [opp.id],
        }, select: { id: true } });
      } else {
        const payload = parsed.value;
        created = await tx.crm_Entitlement.create({ data: {
          name: payload.name, account_id: account.id, type: payload.type, total_cases: payload.totalCases,
          remaining_cases: payload.totalCases, channels: payload.channels,
          start_date: new Date(), end_date: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000), team_id: actor.teamId,
        }, select: { id: true } });
      }

      const completed = await tx.crm_Agentic_Actions.updateMany({
        where: { id: actionId, team_id: actor.teamId, status: "APPROVED", approved_by: actor.userId },
        data: { status: "EXECUTED", executed_at: new Date(), result: { executedBy: actor.userId, recordId: created.id } },
      });
      if (completed.count !== 1) throw new Error("Action state changed");
      return { success: true, httpStatus: 200, status: "EXECUTED" };
    });
  } catch (err: any) {
    systemLogger.error("[DEAL_AGENT] Approval transaction failed", err);
    if (err?.code === "P2034" || err?.code === "P2002") return decisionError(409, "Concurrent approval conflict");
    return decisionError(500, "Approval could not be executed");
  }
}

export async function rejectAction(actionId: string, actor: ScopedActor, reason?: string): Promise<DecisionResult> {
  if (!mayDecideDeal(actor)) return decisionError(403, "Forbidden");
  if (!isObjectId(actionId)) return decisionError(400, "Invalid action ID");
  const action = await prismadb.crm_Agentic_Actions.findFirst({
    where: { id: actionId, team_id: actor.teamId }, select: { id: true, status: true },
  });
  if (!action) return decisionError(404, "Action not found");
  if (action.status !== "PROPOSED") return decisionError(409, "Action not pending approval");
  const rejected = await prismadb.crm_Agentic_Actions.updateMany({
    where: { id: actionId, team_id: actor.teamId, status: "PROPOSED" },
    data: { status: "REJECTED", rejected_at: new Date(), result: { rejectedBy: actor.userId, reason: reason || "" } },
  });
  return rejected.count === 1
    ? { success: true, httpStatus: 200, status: "REJECTED" }
    : decisionError(409, "Action not pending approval");
}
