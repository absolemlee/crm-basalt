import { createHash, randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prismadb } from "@/lib/prisma";
import { canonicalEmail } from "@/lib/session-policy";
import { leadScope, contactMutationScope, isObjectId } from "@/lib/tenant-policy";
import { resolveMailboxActor, type MailboxActor } from "@/lib/mailbox-sync";

export type DeliveryKind = "initial" | "followup";
type DB = Prisma.TransactionClient;
type Scope = { actor: MailboxActor; itemId: string; kind: DeliveryKind; campaignId?: string; leadId?: string };
type Delivery = { scope: Scope; campaignId: string; itemId: string; leadId?: string; contactId?: string; recipient: string; sequence: number;
    subject: string; text: string; html?: string; prompt?: string; unsubscribeToken: string; delayHours: number };
type Content = { subject: string; text: string; html?: string };
type Dependencies = { transport: (d: Delivery, content: Content) => Promise<string | null>;
    generate: (d: Delivery) => Promise<Content>; quota: (d: Delivery) => Promise<boolean>; record: (d: Delivery) => Promise<void> };
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const banned = new Set(["REPLIED_POSITIVE","REPLIED_NEGATIVE","UNSUBSCRIBED","CONVERTED","CLOSED","MEETING_BOOKED"]);
const emailAllowed = (s: string | null | undefined) => !s || !["bounced","complained","unsubscribed","invalid","blocked"].includes(s.toLowerCase());
const optout = { OR: [{ unsubscribed_at: null }, { unsubscribed_at: { isSet: false } }] } as const;
const noreply = { OR: [{ repliedAt: null }, { repliedAt: { isSet: false } }] } as const;

async function eligible(db: DB, scope: Scope): Promise<Delivery | null> {
    const { actor, itemId, kind } = scope;
    const current = await resolveMailboxActor(actor.userId, db);
    if (!current || current.teamId !== actor.teamId || current.version !== actor.version || current.isAdmin !== actor.isAdmin || !isObjectId(itemId)) return null;
    const item = await db.crm_Outreach_Items.findFirst({ where: { id: itemId, channel: "EMAIL",
        AND: [optout as any, noreply as any], status: kind === "initial" ? "PENDING" : { in: ["SENT","DELIVERED","OPENED","CLICKED"] },
        ...(scope.campaignId ? { campaign: scope.campaignId } : {}), ...(scope.leadId ? { lead: scope.leadId } : {}),
        assigned_campaign: { is: { team_id: actor.teamId } }
    } });
    if (!item) return null;
    const campaign = await db.crm_Outreach_Campaigns.findFirst({ where: { id: item.campaign, team_id: actor.teamId,
        status: kind === "initial" ? "ACTIVE" : { in: ["ACTIVE","COMPLETED"] },
        ...(actor.isAdmin ? {} : { OR: [{ user: actor.userId }, { assigned_users: { has: actor.userId } }] }) } });
    if (!campaign || !isObjectId(campaign.user) || (campaign.manifest_locked && (!item.lead || !campaign.manifest_lead_ids.includes(item.lead)))) return null;
    const campaignOwner = await resolveMailboxActor(campaign.user, db);
    if (!campaignOwner || campaignOwner.teamId !== actor.teamId) return null;
    if (item.account_id && !await db.crm_Accounts.findFirst({ where: { id: item.account_id, team_id: actor.teamId }, select: { id: true } })) return null;
    const lead = item.lead ? await db.crm_Leads.findFirst({ where: { id: item.lead, ...leadScope(actor) } }) : null;
    const contact = item.contact_id ? await db.crm_Contacts.findFirst({ where: { id: item.contact_id, ...contactMutationScope(actor) } }) : null;
    if ((item.lead && !lead) || (item.contact_id && !contact) || (!lead && !contact)) return null;
    for (const accountId of [lead?.accountsIDs, contact?.accountsIDs]) {
        if (accountId && (!await db.crm_Accounts.findFirst({where:{id:accountId,team_id:actor.teamId},select:{id:true}}) ||
            (item.account_id && item.account_id !== accountId))) return null;
    }
    if (lead && (lead.opt_out || !emailAllowed(lead.email_status) || banned.has(lead.outreach_status || "") || lead.outreach_meeting_booked_at)) return null;
    if (contact && (contact.opt_out || contact.email_unsubscribed || !emailAllowed(contact.email_status) || contact.status === false)) return null;
    const recipient = canonicalEmail(lead?.email || contact?.email);
    if (!recipient || !/^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(recipient) || (lead && contact && canonicalEmail(contact.email) !== recipient) ||
        (item.candidate_email && canonicalEmail(item.candidate_email) !== recipient)) return null;
    // An opt-out in another matching record in this tenant suppresses delivery too.
    const suppressed = await db.crm_Contacts.count({ where: { team_id: actor.teamId, email: { equals: recipient, mode: "insensitive" },
        OR: [{ opt_out: true }, { email_unsubscribed: true }, { email_status: { in: ["bounced","complained","unsubscribed","invalid","blocked"] } }] } });
    if (suppressed || await db.crm_Leads.count({ where: { team_id: actor.teamId, email: { equals: recipient, mode: "insensitive" }, OR: [
        { opt_out: true }, { outreach_status: "UNSUBSCRIBED" }, { email_status: { in: ["bounced","complained","unsubscribed","invalid","blocked"] } }] } })) return null;
    const delayHours = campaign.followup_delay_hours ?? 72, max = campaign.followup_max_count ?? 2;
    if (kind === "followup") {
        if (!campaign.followup_enabled || !Number.isInteger(delayHours) || delayHours < 1 || delayHours > 720 || !Number.isInteger(max) || max < 1 || max > 20 ||
            item.followup_count >= max || !item.sentAt || (item.next_followup_at ? item.next_followup_at.getTime() : item.sentAt.getTime()+delayHours*3600000) > Date.now()) return null;
    } else if (!item.subject?.trim() || !(item.body_text?.trim() || item.body_html?.trim())) return null;
    return { scope, campaignId: campaign.id, itemId, leadId: lead?.id, contactId: contact?.id, recipient,
        sequence: kind === "initial" ? 0 : item.followup_count+1, subject: item.subject || "Follow-up", text: item.body_text || "", html: item.body_html || undefined,
        prompt: campaign.followup_prompt || undefined, unsubscribeToken: item.unsubscribe_token || "", delayHours };
}
function deliveryKey(d: Delivery) { return d.itemId + ":" + d.sequence; }

async function claim(scope: Scope): Promise<Delivery | null> {
    try {
        return await prismadb.$transaction(async (db: DB) => {
            const d = await eligible(db, scope);
            if (!d) return null;
            const token = d.unsubscribeToken || randomBytes(24).toString("base64url");
            await db.outboundDeliveryAttempt.create({ data: { key: deliveryKey(d), teamId: scope.actor.teamId,
                userId: scope.actor.userId, campaignId: d.campaignId, itemId: d.itemId, sequence: d.sequence, recipientHash: hash(d.recipient) } });
            if (!d.unsubscribeToken) {
                const changed = await db.crm_Outreach_Items.updateMany({ where: { id: d.itemId, campaign: d.campaignId,
                    assigned_campaign: { is: { team_id: scope.actor.teamId } } }, data: { unsubscribe_token: token } });
                if (changed.count !== 1) throw new Error("Outreach item changed");
            }
            return { ...d, unsubscribeToken: token };
        });
    } catch (err: any) {
        if (err?.code === "P2002" || err?.code === "P2034") return null;
        throw err;
    }
}

async function markReview(d: Delivery) {
    await prismadb.outboundDeliveryAttempt.updateMany({ where: { key: deliveryKey(d), teamId: d.scope.actor.teamId, status: "CLAIMED" }, data: { status: "REVIEW_REQUIRED" } });
}
async function finalize(d: Delivery, messageId: string) {
    await prismadb.$transaction(async (db: DB) => {
        const current = await eligible(db, d.scope);
        if (!current || current.sequence !== d.sequence || current.recipient !== d.recipient) throw new Error("Delivery state changed");
        const where: Prisma.crm_Outreach_ItemsWhereInput = { id: d.itemId, campaign: d.campaignId,
            assigned_campaign: { is: { team_id: d.scope.actor.teamId } }, status: d.scope.kind === "initial" ? "PENDING" : { in: ["SENT","DELIVERED","OPENED","CLICKED"] },
            AND: [optout as any,noreply as any], ...(d.scope.kind === "followup" ? { followup_count: d.sequence-1 } : {}) };
        const updated = await db.crm_Outreach_Items.updateMany({ where, data: d.scope.kind === "initial" ?
            { status: "SENT", sentAt: new Date(), message_id: messageId, error_message: null } :
            { followup_count: { increment: 1 }, next_followup_at: new Date(Date.now()+d.delayHours*3600000) } });
        if (updated.count !== 1) throw new Error("Delivery state changed");
        if (d.scope.kind === "initial") {
            const counted = await db.crm_Outreach_Campaigns.updateMany({where:{id:d.campaignId,team_id:d.scope.actor.teamId},data:{emails_sent:{increment:1}}});
            if(counted.count !== 1) throw new Error("Campaign changed");
        }
        if (d.leadId) await db.crm_Leads.updateMany({ where: { id: d.leadId, ...leadScope(d.scope.actor), email: {equals: current.recipient, mode:"insensitive"} },
            data: d.scope.kind === "initial" ? { outreach_status: "SENT", outreach_sent_at: new Date() } : { outreach_followup_sent_at: new Date() } });
        await db.crm_Lead_Activities.create({ data: { lead: d.leadId, contact: d.contactId, user: d.scope.actor.userId, type: d.scope.kind === "initial" ? "EMAIL_SENT" : "followup_sent",
            direction: "OUTBOUND", channel: "EMAIL", metadata: { campaignId: d.campaignId, messageId, deliverySequence: d.sequence } } });
        const attempt = await db.outboundDeliveryAttempt.updateMany({ where: { key: deliveryKey(d), teamId: d.scope.actor.teamId, status: "CLAIMED" }, data: { status: "SENT", messageId } });
        if (attempt.count !== 1) throw new Error("Delivery claim changed");
        await db.systemActivity.create({ data: { team_id: d.scope.actor.teamId, userId: d.scope.actor.userId, action: "OUTBOUND_DELIVERY_SENT", resource: d.itemId } });
    });
}
async function defaultGenerate(d: Delivery): Promise<Content> {
    if (d.scope.kind === "initial") return { subject: d.subject, text: d.text, html: d.html };
    const { getAiSdkModel, logAiUsage } = await import("@/lib/varuni");
    const { generateObject } = await import("ai");
    const { z } = await import("zod");
    const { model, modelId } = await getAiSdkModel({ userId: d.scope.actor.userId, teamId: d.scope.actor.teamId }, "email");
    if (!model) throw new Error("No authorized AI model");
    const { object, usage } = await generateObject({ model, schema: z.object({ subject: z.string().min(1).max(200), body: z.string().min(1).max(5000) }),
        system: "Draft a short, polite follow-up email referencing the previous subject. Return plain text. Never change the recipient or introduce new contact details.",
        prompt: JSON.stringify({ priorSubject: d.subject, authorizedCampaignPrompt: d.prompt || "" }) });
    await logAiUsage({ teamId: d.scope.actor.teamId,userId:d.scope.actor.userId,service:"email",model:modelId || "unknown",
        usage:{promptTokens:(usage as any)?.promptTokens || 0,completionTokens:(usage as any)?.completionTokens || 0},description:"Campaign follow-up draft" });
    return { subject: object.subject, text: object.body };
}
function addUnsubscribe(d: Delivery, c: Content): Content {
    const raw = process.env.NEXTAUTH_URL || process.env.NEXT_PUBLIC_APP_URL;
    const origin = raw ? new URL(raw) : null;
    if (!origin || origin.username || origin.password || (origin.protocol !== "https:" && !(origin.protocol === "http:" && ["localhost","127.0.0.1"].includes(origin.hostname)))) throw new Error("Unsubscribe origin not configured");
    if (!/^[A-Za-z0-9_-]{16,200}$/.test(d.unsubscribeToken)) throw new Error("Invalid unsubscribe token");
    const url = origin.origin + "/api/outreach/unsubscribe/" + encodeURIComponent(d.unsubscribeToken);
    return { subject: c.subject.replace(/[\r\n]/g," ").slice(0,200), text: c.text + "\n\nUnsubscribe: " + url,
        html: c.html ? c.html + '<p><a href="'+url+'">Unsubscribe</a></p>' : undefined };
}
const defaults: Dependencies = {
    transport: async (d, content) => (await import("@/lib/email/team-mailer")).sendTeamEmail(d.scope.actor.teamId, { ...content, to: d.recipient, senderId: d.scope.actor.userId }, "OUTREACH"),
    generate: defaultGenerate,
    quota: async d => (await (await import("@/lib/usage-quota")).checkUsageQuota(d.scope.actor.teamId,d.scope.actor.userId,"email")).allowed,
    record: async d => (await import("@/lib/usage-quota")).recordUsage(d.scope.actor.teamId,d.scope.actor.userId,"email"),
};
/** No external retry if a claimed attempt's outcome is unknown. DI is internal, used by isolated tests only. */
export async function dispatchDelivery(scope: Scope, dependencies: Dependencies = defaults) {
    const d = await claim(scope);
    if (!d) return { status: "skipped" as const };
    try {
        if (!await dependencies.quota(d)) { await markReview(d); return { status: "review" as const }; }
        const content = addUnsubscribe(d, await dependencies.generate(d));
        const current = await eligible(prismadb, scope);
        if (!current || current.recipient !== d.recipient || current.sequence !== d.sequence || current.unsubscribeToken !== d.unsubscribeToken || (scope.kind === "initial" && (current.subject !== d.subject || current.text !== d.text || current.html !== d.html))) throw new Error("Delivery authorization changed");
        const messageId = (await dependencies.transport(d, content))?.replace(/[<>]/g,"").trim();
        if (!messageId) throw new Error("Delivery not confirmed");
        await finalize(d, messageId);
        await dependencies.record(d).catch(()=>{ console.error("[OUTBOUND] Usage recording failed"); });
        return { status: "sent" as const };
    } catch { await markReview(d); return { status: "review" as const }; }
}

export async function campaignBatch(kind: DeliveryKind, fixed?: { actor: MailboxActor; campaignId: string }) {
    const items = await prismadb.crm_Outreach_Items.findMany({ where: { channel: "EMAIL", status: kind === "initial" ? "PENDING" : { in: ["SENT","DELIVERED","OPENED","CLICKED"] },
        ...(fixed ? { campaign: fixed.campaignId } : {}), AND: [optout as any,noreply as any],
        assigned_campaign: { is: { ...(fixed ? { team_id: fixed.actor.teamId } : {}), status: kind === "initial" ? "ACTIVE" : { in: ["ACTIVE","COMPLETED"] },
            ...(kind === "followup" ? { followup_enabled: true } : {}) } } },
        select: { id: true, campaign: true, assigned_campaign: { select: { team_id: true, user: true } } }, take: 50, orderBy: { createdAt: "asc" } });
    const results = { processed: 0, errors: 0, skipped: 0 };
    for (const item of items) {
        try {
            const actor = fixed?.actor || (item.assigned_campaign?.user ? await resolveMailboxActor(item.assigned_campaign.user) : null);
            if (!actor || actor.teamId !== item.assigned_campaign?.team_id) { results.skipped++; continue; }
            const result = await dispatchDelivery({ actor, campaignId: item.campaign, itemId: item.id, kind });
            if (result.status === "sent") results.processed++;
            else if (result.status === "review") results.errors++;
            else results.skipped++;
        } catch { results.errors++; }
    }
    return results;
}
