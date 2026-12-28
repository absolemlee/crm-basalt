// Internal service only; callers authenticate browser session or cron before fetching mail.
import { Prisma } from "@prisma/client";
import { conversionId } from "@/lib/lead-identity";
import { prismadb } from "@/lib/prisma";
import { canonicalEmail } from "@/lib/session-policy";
import { contactMutationScope, isObjectId, isTenantManager, leadScope, normalizedTeamRole } from "@/lib/tenant-policy";
import { hasEnrolledMfa, requiresPrivilegedMfa } from "@/lib/privileged-mfa-policy";

export type MailboxActor = { userId: string; teamId: string; isAdmin: boolean; version: number };
export type MailboxReply = { email: string; snippet: string; date: string; threadId: string; messageId?: string };
type DB = Prisma.TransactionClient;
type ReplyTarget = { id: string; kind: "LEAD" | "CONTACT"; firstName?: string | null; lastName?: string | null; company?: string | null; accountId?: string | null };
export type MailboxMatch = { target: ReplyTarget; outreach?: { id: string; campaign: string; subject: string | null } };

export async function resolveMailboxActor(userId: string, db: DB = prismadb): Promise<MailboxActor | null> {
    if (!isObjectId(userId)) return null;
    const user = await db.users.findUnique({ where: { id: userId }, select: {
        id: true, team_id: true, userStatus: true, mustChangePassword: true, team_role: true,
        is_admin: true, is_account_admin: true, session_version: true, mfaEnabled: true, mfaSecret: true,
        authenticators: { select: { id: true } }, assigned_team: { select: { status: true } },
    } });
    if (!user || !isObjectId(user.team_id) || user.userStatus !== "ACTIVE" || user.mustChangePassword ||
        user.assigned_team?.status !== "ACTIVE" || !["MEMBER","OWNER","ADMIN","SUPER_ADMIN","PLATFORM_ADMIN"].includes(normalizedTeamRole(user)) ||
        (requiresPrivilegedMfa(user) && !hasEnrolledMfa(user)) || !Number.isSafeInteger(user.session_version)) return null;
    return { userId: user.id, teamId: user.team_id, isAdmin: isTenantManager(user), version: user.session_version };
}

async function currentActor(db: DB, actor: MailboxActor) {
    const current = await resolveMailboxActor(actor.userId, db);
    if (!current || current.teamId !== actor.teamId || current.version !== actor.version || current.isAdmin !== actor.isAdmin) {
        throw new Error("Mailbox authorization changed");
    }
    return current;
}

export async function verifyMailboxActor(actor: MailboxActor) { return currentActor(prismadb, actor); }

async function findTarget(db: DB, actor: MailboxActor, email: string): Promise<ReplyTarget | null> {
    // Ambiguous duplicate matches within the permitted scope must not pick an arbitrary CRM record.
    const leads = await db.crm_Leads.findMany({ where: { ...leadScope(actor), email }, take: 2 });
    if (leads.length > 1) return null;
    if (leads.length === 1) {
        const l = leads[0];
        return { id: l.id, kind: "LEAD", firstName: l.firstName, lastName: l.lastName, company: l.company, accountId: l.accountsIDs };
    }
    const contacts = await db.crm_Contacts.findMany({ where: { ...contactMutationScope(actor), email }, take: 2 });
    if (contacts.length !== 1) return null;
    const c = contacts[0];
    return { id: c.id, kind: "CONTACT", firstName: c.first_name, lastName: c.last_name, accountId: c.accountsIDs };
}

function linkFor(target: ReplyTarget) {
    return target.kind === "LEAD" ? { lead: target.id, contact: null } : { contact: target.id, lead: null };
}
function campaignScope(actor: MailboxActor): Prisma.crm_Outreach_CampaignsWhereInput {
    return { team_id: actor.teamId, ...(actor.isAdmin ? {} : { OR: [{ user: actor.userId }, { assigned_users: { has: actor.userId } }] }) };
}
function outreachScope(actor: MailboxActor, target: ReplyTarget): Prisma.crm_Outreach_ItemsWhereInput {
    return { ...(target.kind === "LEAD" ? { lead: target.id } : { contact_id: target.id, OR: [{ lead: null }, { lead: { isSet: false } }] }),
        status: { in: ["SENT", "DELIVERED"] }, assigned_campaign: { is: campaignScope(actor) } };
}
async function scopedAccount(db: DB, actor: MailboxActor, id: string | null | undefined) {
    return isObjectId(id) ? db.crm_Accounts.findFirst({ where: { id, team_id: actor.teamId }, select: { id: true, name: true } }) : null;
}
async function syncContact(db: DB, actor: MailboxActor, leadId: string) {
    const lead = await db.crm_Leads.findFirst({ where: { id: leadId, ...leadScope(actor) } });
    if (!lead) throw new Error("Lead authorization changed");
    const tag = "leadId:" + lead.id;
    const candidates = await db.crm_Contacts.findMany({where:{team_id:actor.teamId,tags:{has:tag}},select:{id:true},take:2});
    if (candidates.length > 1) return;
    const existing = candidates.length ? await db.crm_Contacts.findMany({ where: { id:candidates[0].id,...contactMutationScope(actor), tags: { has: tag } }, take: 2 }) : [];
    if (candidates.length && !existing.length) return;
    const account = await scopedAccount(db, actor, lead.accountsIDs);
    const assignee = lead.assigned_to && await db.users.findFirst({ where: { id: lead.assigned_to, team_id: actor.teamId, userStatus: "ACTIVE" }, select: { id: true } });
    const pools = await db.crm_Lead_Pools_Leads.findMany({ where: { lead: lead.id, assigned_pool: { is: { team_id: actor.teamId } } }, select: { assigned_pool: { select: { name: true } } } });
    const board = lead.project ? await db.boards.findFirst({ where: { id: lead.project, team_id: actor.teamId }, select: { id: true, title: true } }) : null;
    const tags = Array.from(new Set([...(existing[0]?.tags || []), tag, ...pools.flatMap(p => p.assigned_pool?.name ? ["lead_pool:" + p.assigned_pool.name] : []), ...(board ? ["project:" + board.title, "projectId:" + board.id] : [])]));
    const info = { first_name: lead.firstName || undefined, last_name: lead.lastName || "Unknown", email: lead.email || undefined,
        mobile_phone: lead.phone || undefined, position: lead.jobTitle || undefined, description: lead.description || undefined,
        accountsIDs: account?.id ?? undefined, tags, ...(lead.opt_out?{opt_out:true}:{}) };
    let contactId: string;
    if (existing.length) {
        const changed = await db.crm_Contacts.updateMany({ where: { id: existing[0].id, ...contactMutationScope(actor) }, data: info });
        if (changed.count !== 1) throw new Error("Contact authorization changed");
        contactId = existing[0].id;
    } else {
        contactId = (await db.crm_Contacts.create({ data: { ...info, id:conversionId("contact",actor.teamId,lead.id), v: 1, team_id: actor.teamId, assigned_to: assignee ? assignee.id : actor.userId,
            created_by: actor.userId, createdBy: actor.userId, type: "Prospect" }, select: { id: true } })).id;
    }
    await db.crm_Lead_Activities.create({ data: { lead: lead.id, user: actor.userId, type: existing.length ? "contact_synced" : "contact_created", metadata: { contactId } } });
}

/** Apply provider-fetched mail only after re-resolving its mailbox owner. No provider I/O here. */
export async function applyMailboxReply(actor: MailboxActor, provider: "gmail" | "outlook", detail: MailboxReply): Promise<MailboxMatch | null> {
    const email = canonicalEmail(detail.email);
    if (!email || !detail.threadId || detail.threadId.length > 1024) return null;
    return await prismadb.$transaction(async (db: DB) => {
        const active = await currentActor(db, actor);
        const target = await findTarget(db, active, email);
        if (!target) return null;
        const link = linkFor(target);
        const previous = await db.crm_Lead_Activities.findMany({ where: { ...link, user: active.userId, type: "reply_received",
            createdAt: { gte: new Date(Date.now() - 48 * 3600000) } }, select: { metadata: true } });
        if (previous.some(p => {
            const m = p.metadata as any;
            return m?.provider === provider && (m.threadId === detail.threadId || (!!detail.messageId && m.messageId === detail.messageId));
        })) return null;
        if (target.kind === "LEAD") {
            const changed = await db.crm_Leads.updateMany({ where: { id: target.id, ...leadScope(active) }, data: { pipeline_stage: "Engage_Human" } });
            if (changed.count !== 1) throw new Error("Lead authorization changed");
            await syncContact(db, active, target.id);
        }
        await db.crm_Lead_Activities.create({ data: { ...link, user: active.userId, type: "reply_received",
            metadata: { provider, from_email: email, snippet: detail.snippet.slice(0, 4000), threadId: detail.threadId, date: detail.date, ...(detail.messageId ? { messageId: detail.messageId } : {}) } } });
        const item = provider === "gmail" ? await db.crm_Outreach_Items.findFirst({ where: outreachScope(active, target), orderBy: { sentAt: "desc" },
            select: { id: true, campaign: true, subject: true } }) : null;
        return { target, ...(item ? { outreach: item } : {}) };
    });
}

/** Apply sentiment only to the still-authorized record and campaign, with a conditional status claim. */
export async function applyMailboxSentiment(actor: MailboxActor, match: MailboxMatch, detail: MailboxReply, sentiment: { sentiment: "POSITIVE" | "NEGATIVE" | "NEUTRAL"; reasoning: string }) {
    if (!match.outreach) return false;
    return await prismadb.$transaction(async (db: DB) => {
        const active = await currentActor(db, actor);
        const email = canonicalEmail(detail.email);
        const target = email ? await findTarget(db, active, email) : null;
        if (!target || target.id !== match.target.id || target.kind !== match.target.kind) return false;
        const where = { ...outreachScope(active, target), id: match.outreach!.id, campaign: match.outreach!.campaign };
        const item = await db.crm_Outreach_Items.findFirst({ where, select: { id: true, campaign: true, account_id: true, contact_id: true } });
        if (!item) return false;
        const changed = await db.crm_Outreach_Items.updateMany({ where, data: { status: "REPLIED", repliedAt: new Date(),
            reply_snippet: detail.snippet.slice(0,500), reply_sentiment: sentiment.sentiment, reply_analyzed_at: new Date() } });
        if (changed.count !== 1) return false;
        if (target.kind === "LEAD" && sentiment.sentiment !== "NEUTRAL") {
            await db.crm_Leads.updateMany({ where: { id: target.id, ...leadScope(active) }, data: {
                outreach_status: sentiment.sentiment === "POSITIVE" ? "REPLIED_POSITIVE" : "REPLIED_NEGATIVE" } });
        }
        if (sentiment.sentiment === "POSITIVE") {
            const account = await scopedAccount(db, active, item.account_id || target.accountId);
            const contactId = item.contact_id || (target.kind === "CONTACT" ? target.id : null);
            const contact = contactId ? await db.crm_Contacts.findFirst({ where: { id: contactId, ...contactMutationScope(active) }, select: { id: true } }) : null;
            if (account && (!contactId || contact)) {
                await db.crm_Opportunities.create({ data: { v: 1, name: "Outreach: " + account.name, account: account.id,
                    contact: contact?.id, lead_id: target.kind === "LEAD" ? target.id : undefined, assigned_to: active.userId, team_id: active.teamId,
                    status: "ACTIVE", lead_source: "Outreach Campaign", description: "Auto-created from positive reply. AI reasoning: " + sentiment.reasoning.slice(0,4000) } });
                if (target.kind === "LEAD") await db.crm_Leads.updateMany({ where: { id: target.id, ...leadScope(active) }, data: { pipeline_stage: "Offering" } });
            }
            // Opportunity.campaign references crm_campaigns, not this outreach-campaign model.
            // Never put an outreach ID into that distinct FK.
            await db.crm_Outreach_Campaigns.updateMany({ where: { id: item.campaign, ...campaignScope(active) }, data: { meetings_booked: { increment: 1 } } });
        }
        return true;
    });
}
