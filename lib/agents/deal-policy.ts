import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { isObjectId, type ScopedActor } from "@/lib/tenant-policy";

export function validDealCronSecret(provided: string | null, configured: string | undefined): boolean {
  if (!provided || !configured?.trim()) return false;
  const a = Buffer.from(provided), b = Buffer.from(configured);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function dealOpportunityScope(actor: ScopedActor) {
  return { team_id: actor.teamId, ...(actor.isAdmin ? {} : { assigned_to: actor.userId }) };
}

export function mayDecideDeal(actor: ScopedActor): boolean {
  return isObjectId(actor.teamId) && isObjectId(actor.userId) && actor.isAdmin && actor.teamRole !== "VIEWER";
}

const text = z.string().trim().min(1).max(1000);
const longText = z.string().trim().min(1).max(10000);
const money = z.number().finite().min(0).max(100000000);
const amount = money.refine(n => Math.abs(n * 100 - Math.round(n * 100)) < 0.00001, "Use currency precision");
const quoteItem = z.object({
  name: text, description: longText.optional(),
  quantity: z.number().int().min(1).max(10000), unitPrice: amount,
}).strict();
const quote = z.object({ title: text.optional(), notes: longText.optional(), lineItems: z.array(quoteItem).min(1).max(100), totalAmount: amount.optional() }).strict();
const invoice = z.object({ amount, description: longText.optional(), partnerName: text.optional(), partnerEmail: z.string().email().max(320).optional() }).strict();
const entitlement = z.object({
  name: text, type: z.enum(["cases", "hours", "unlimited"]),
  totalCases: z.number().int().min(1).max(1000000).optional(),
  channels: z.array(z.enum(["email", "phone", "chat", "portal"])).min(1).max(4),
}).strict().refine(p => (p.type === "cases" ? p.totalCases !== undefined : p.totalCases === undefined) && p.type !== "hours", "Only supported case or unlimited entitlement types");

export function approvalPayload(type: string, payload: unknown) {
  switch (type) {
    case "SEND_QUOTE": {
      const value = quote.parse(payload);
      const total = value.lineItems.reduce((sum, i) => sum + Math.round(i.unitPrice * 100) * i.quantity, 0) / 100;
      if (total > 100000000 || (value.totalAmount !== undefined && Math.abs(total - value.totalAmount) > 0.00001)) throw new Error("Invalid quote total");
      return { kind: "SEND_QUOTE" as const, value, total };
    }
    case "CREATE_INVOICE": return { kind: "CREATE_INVOICE" as const, value: invoice.parse(payload) };
    case "APPROVE_ENTITLEMENT": return { kind: "APPROVE_ENTITLEMENT" as const, value: entitlement.parse(payload) };
    default: throw new Error("Unsupported approval action");
  }
}

export const supportedApproval = (type: string) => ["SEND_QUOTE", "CREATE_INVOICE", "APPROVE_ENTITLEMENT"].includes(type);

export const modelActionSchema = z.object({
  actionType: z.enum(["SEND_QUOTE","CREATE_INVOICE","APPROVE_ENTITLEMENT","GENERATE_CONTRACT","MOVE_STAGE","ESCALATE_HUMAN","DRAFT_RESPONSE","SEND_FOLLOWUP","ATTACH_DOC"]),
  requiresHuman: z.boolean().optional(),
  payload: z.record(z.string(), z.unknown()),
  reasoning: longText,
}).strict();

export function interpretModelActions(raw: string) {
  const parsed = z.array(modelActionSchema).max(10).parse(JSON.parse(raw));
  for (const action of parsed) {
    if (supportedApproval(action.actionType)) approvalPayload(action.actionType, action.payload);
    if (action.actionType === "MOVE_STAGE") z.object({ stage: z.enum(["ACTIVE","INACTIVE","PENDING","CLOSED"]) }).strict().parse(action.payload);
    if (action.actionType === "ESCALATE_HUMAN") z.object({ reason: longText.optional() }).strict().parse(action.payload);
    if (!supportedApproval(action.actionType) && !["MOVE_STAGE","ESCALATE_HUMAN"].includes(action.actionType)) throw Error("Unregistered model action");
  }
  return parsed;
}
