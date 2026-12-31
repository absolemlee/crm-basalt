/** Metadata-only, on-demand projections from original CRM channel records.
 * No source content, provider operations, inferred case links, or copied history.
 * An authenticated browser actor must be resolved by the existing mailbox boundary.
 */
import { createHash } from "node:crypto";
import { confirmActor, problem, type DB } from "@/lib/campaign-policy";
import { interactionGovernanceVisible } from "@/lib/interactions/governance";
import { messageScope } from "@/lib/internal-message-policy";
import { isObjectId, leadScope, contactMutationScope } from "@/lib/tenant-policy";
import type { MailboxActor } from "@/lib/mailbox-sync";

export const sourceKinds = [
    "MAILBOX_EMAIL", "DIRECT_EMAIL_ATTEMPT", "INTERNAL_MESSAGE",
    "SMS_DISPATCH_ATTEMPT", "VOICE_DISPATCH_ATTEMPT", "PORTAL_MESSAGE",
] as const;
export type SourceKind = typeof sourceKinds[number];
type Direction = "INBOUND" | "OUTBOUND";
type Channel = "EMAIL" | "INTERNAL" | "SMS" | "VOICE" | "PORTAL";
type SourceStatus = "MAILBOX_STORED" | "INTERNAL_SENT" | "PORTAL_STORED" |
    "ATTEMPT_CLAIMED" | "REVIEW_REQUIRED" | "PROVIDER_ACCEPTED" |
    "STOP_REQUESTED" | "STOP_REVIEW_REQUIRED" | "CALL_ENDED";
type SourceMetadata = {
    source_kind: SourceKind;
    source_record_id: string;
    channel: Channel;
    direction: Direction;
    status: SourceStatus;
    occurred_at: Date;
    status_updated_at: Date | null;
};
export function parseSourceKind(value: unknown): SourceKind {
    if (typeof value !== "string" || !(sourceKinds as readonly string[]).includes(value)) {
        return problem(400, "Invalid interaction source kind");
    }
    return value as SourceKind;
}
const denied = (): never => problem(404, "Interaction source unavailable");
const timestamp = (value: unknown): value is Date => value instanceof Date && Number.isFinite(value.getTime());
function metadata(kind: SourceKind, id: string, channel: Channel, direction: Direction,
    status: SourceStatus, occurredAt: unknown, updatedAt: unknown = null): SourceMetadata {
    if (!timestamp(occurredAt) || (updatedAt != null && !timestamp(updatedAt)) ||
        !interactionGovernanceVisible({ occurred_at: occurredAt }, new Date())) return denied();
    return { source_kind: kind, source_record_id: id, channel, direction, status,
        occurred_at: occurredAt, status_updated_at: timestamp(updatedAt) ? updatedAt : null };
}
function emailAttemptStatus(status: string, receipt: string | null): SourceStatus {
    // A transport return receipt confirms provider acceptance, never delivery or reading.
    if (status === "SENT" && receipt?.trim()) return "PROVIDER_ACCEPTED";
    if (status === "CLAIMED" && !receipt) return "ATTEMPT_CLAIMED";
    return "REVIEW_REQUIRED";
}
async function authorizedRelations(db: DB, actor: MailboxActor,
    lead: string | null, contact: string | null, account: string | null) {
    if (lead !== null && (!isObjectId(lead) ||
        !await db.crm_Leads.findFirst({ where: { id: lead, ...leadScope(actor) }, select: { id: true } }))) return denied();
    if (contact !== null && (!isObjectId(contact) ||
        !await db.crm_Contacts.findFirst({ where: { id: contact, ...contactMutationScope(actor) }, select: { id: true } }))) return denied();
    if (account !== null && (!isObjectId(account) ||
        !await db.crm_Accounts.findFirst({
            where: { id: account, team_id: actor.teamId, ...(actor.isAdmin ? {} :
                { OR: [{ assigned_to: actor.userId }, { createdBy: actor.userId }] }) },
            select: { id: true },
        }))) return denied();
}

export async function readInteractionSource(db: DB, actor: MailboxActor, inputKind: unknown, inputId: unknown): Promise<SourceMetadata> {
    await confirmActor(db, actor);
    const kind = parseSourceKind(inputKind);
    if (!isObjectId(inputId)) return problem(400, "Invalid interaction source ID");
    const id = inputId.toLowerCase();
    switch (kind) {
        case "MAILBOX_EMAIL": {
            // Mailbox ownership is private, including against same-team administrators.
            const row = await db.crm_Emails.findFirst({
                where: { id, team_id: actor.teamId, user_id: actor.userId },
                select: { lead_id: true, contact_id: true, account_id: true, is_inbound: true, date: true, updatedAt: true },
            });
            if (!row) return denied();
            await authorizedRelations(db, actor, row.lead_id, row.contact_id, row.account_id);
            return metadata(kind, id, "EMAIL", row.is_inbound ? "INBOUND" : "OUTBOUND",
                "MAILBOX_STORED", row.date, row.updatedAt);
        }
        case "DIRECT_EMAIL_ATTEMPT": {
            const row = await db.directEmailAttempt.findFirst({
                where: { id, teamId: actor.teamId, userId: actor.userId },
                select: { leadId: true, contactId: true, accountId: true, status: true, messageId: true, createdAt: true, updatedAt: true },
            });
            if (!row || (!row.leadId && !row.contactId && !row.accountId)) return denied();
            await authorizedRelations(db, actor, row.leadId, row.contactId, row.accountId);
            return metadata(kind, id, "EMAIL", "OUTBOUND", emailAttemptStatus(row.status, row.messageId), row.createdAt, row.updatedAt);
        }
        case "INTERNAL_MESSAGE": {
            // Require a sent record, and a current, unhidden participant; no drafts or deleted copies.
            const row = await db.internalMessage.findFirst({
                where: { id, ...messageScope(actor), status: { in: ["SENT", "READ", "ARCHIVED"] },
                    AND: [{ OR: [
                        { sender_id: actor.userId, NOT: { labels: { hasSome: ["purged", "trash"] } } },
                        { sender_id: { not: actor.userId }, recipients: { some: {
                            recipient_id: actor.userId, is_deleted: false,
                            OR: [{ is_hidden: false }, { is_hidden: null }, { is_hidden: { isSet: false } }],
                        } } },
                    ] }],
                },
                select: { sender_id: true, sentAt: true, updatedAt: true },
            });
            if (!row || !await db.users.findFirst({ where: { id: row.sender_id, team_id: actor.teamId }, select: { id: true } })) return denied();
            return metadata(kind, id, "INTERNAL", row.sender_id === actor.userId ? "OUTBOUND" : "INBOUND",
                "INTERNAL_SENT", row.sentAt, row.updatedAt);
        }
        case "SMS_DISPATCH_ATTEMPT": {
            const row = await db.smsDispatchAttempt.findFirst({
                where: { id, teamId: actor.teamId, userId: actor.userId },
                select: { leadId: true, status: true, messageId: true, createdAt: true, updatedAt: true },
            });
            if (!row || !row.leadId) return denied();
            await authorizedRelations(db, actor, row.leadId, null, null);
            return metadata(kind, id, "SMS", "OUTBOUND", emailAttemptStatus(row.status, row.messageId), row.createdAt, row.updatedAt);
        }
        case "VOICE_DISPATCH_ATTEMPT": {
            const row = await db.voiceDispatchAttempt.findFirst({
                where: { id, teamId: actor.teamId, userId: actor.userId },
                select: { leadId: true, key: true, region: true, instanceId: true, contactId: true, status: true, createdAt: true, updatedAt: true },
            });
            if (!row || !row.leadId) return denied();
            await authorizedRelations(db, actor, row.leadId, null, null);
            let status: SourceStatus = "REVIEW_REQUIRED";
            if (row.status === "CLAIMED" && !row.contactId) status = "ATTEMPT_CLAIMED";
            if (row.contactId && await db.voiceProviderReceipt.findFirst({
                where: { teamId: actor.teamId, attemptKey: row.key, key: createHash("sha256").update(row.region + ":" + row.instanceId + ":" + row.contactId).digest("hex") },
                select: { id: true },
            })) {
                if (row.status === "STARTED") status = "PROVIDER_ACCEPTED";
                else if (row.status === "STOPPING") status = "STOP_REQUESTED";
                else if (row.status === "STOP_REVIEW_REQUIRED") status = "STOP_REVIEW_REQUIRED";
                else if (row.status === "ENDED") status = "CALL_ENDED";
            }
            return metadata(kind, id, "VOICE", "OUTBOUND", status, row.createdAt, row.updatedAt);
        }
        case "PORTAL_MESSAGE": {
            // Portal content is manager-scoped; verify project ownership and the message's explicit portal relation.
            if (!actor.isAdmin) return denied();
            const row = await db.crm_Portal_Message.findFirst({
                where: { id, assigned_portal: { is: { team_id: actor.teamId,
                    OR: [{ project: null }, { project: { isSet: false } }, { assigned_project: { is: { team_id: actor.teamId } } }],
                } } },
                select: { sentAt: true },
            });
            if (!row) return denied();
            // Stored in the portal does not establish that any customer has viewed it.
            return metadata(kind, id, "PORTAL", "OUTBOUND", "PORTAL_STORED", row.sentAt);
        }
    }
}
