import { NextResponse } from "next/server";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { processDealWithAgent } from "@/lib/agents/deal-agent";
import { systemLogger } from "@/lib/logger";
import { prismadb } from "@/lib/prisma";
import { isObjectId } from "@/lib/tenant-policy";
import { dealOpportunityScope, validDealCronSecret } from "@/lib/agents/deal-policy";

export async function POST(req: Request) {
  try {
    const actor = await getCurrentUserTeamId();
    const cron = !actor && validDealCronSecret(req.headers.get("x-cron-secret"), process.env.CRON_SECRET);
    if (!actor && !cron) return new NextResponse("Unauthorized", { status: 401 });
    if (actor && (!actor.teamId || actor.teamRole === "VIEWER")) return new NextResponse("Forbidden", { status: 403 });

    const body = await req.json().catch(() => null);
    if (!isObjectId(body?.opportunityId) ||
      (body.replySnippet !== undefined && (typeof body.replySnippet !== "string" || body.replySnippet.length > 10000))) {
      return new NextResponse("Invalid deal request", { status: 400 });
    }

    const scope = actor?.teamId ? dealOpportunityScope({ ...actor, teamId: actor.teamId }) : {};
    const opportunity = await prismadb.crm_Opportunities.findFirst({
      where: { id: body.opportunityId, ...scope },
      select: { id: true, account: true, contact: true, lead_id: true, campaign: true, assigned_to: true, team_id: true },
    });
    if (!opportunity || !isObjectId(opportunity.team_id) || !isObjectId(opportunity.account)) {
      return new NextResponse("Opportunity not found", { status: 404 });
    }

    const teamId = opportunity.team_id;
    const userId = actor?.userId || opportunity.assigned_to;
    if (!isObjectId(userId)) return new NextResponse("Opportunity not found", { status: 404 });
    const [team, account, contact, lead, cronUser, campaign] = await Promise.all([
      prismadb.team.findFirst({ where: { id: teamId, status: "ACTIVE" }, select: { id: true } }),
      prismadb.crm_Accounts.findFirst({ where: { id: opportunity.account, team_id: teamId }, select: { id: true } }),
      opportunity.contact ? prismadb.crm_Contacts.findFirst({ where: { id: opportunity.contact, team_id: teamId }, select: { id: true } }) : null,
      opportunity.lead_id ? prismadb.crm_Leads.findFirst({ where: { id: opportunity.lead_id, team_id: teamId }, select: { id: true } }) : null,
      cron ? prismadb.users.findFirst({ where: { id: userId, team_id: teamId, userStatus: "ACTIVE" }, select: { id: true } }) : null,
      opportunity.campaign ? prismadb.crm_Outreach_Campaigns.findFirst({ where: { id: opportunity.campaign, team_id: teamId }, select: { id: true, document_ids: true } }) : null,
    ]);
    // Broken/cross-tenant links are not passed to the agent. Legacy CRM campaign
    // IDs that have no authorized outreach-campaign record are omitted.
    if (!team || !account || (opportunity.contact && !contact) || (opportunity.lead_id && !lead) || (cron && !cronUser)) {
      return new NextResponse("Opportunity not found", { status: 404 });
    }
    const docs = campaign?.document_ids?.length ? await prismadb.documents.findMany({
      where: { id: { in: campaign.document_ids }, team_id: teamId }, select: { id: true },
    }) : [];

    const result = await processDealWithAgent({
      opportunityId: opportunity.id, campaignId: campaign?.id,
      accountId: account.id, contactId: contact?.id, leadId: lead?.id,
      teamId, userId, replySnippet: body.replySnippet, documentIds: docs.map((doc: { id: string }) => doc.id),
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    systemLogger.error("[DEAL_AGENT_PROCESS]", error);
    return new NextResponse("Internal Error", { status: 500 });
  }
}
