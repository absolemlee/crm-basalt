// Server-only internal SNS authorization. Never follow a payload SubscribeURL.
import { createHash, verify, X509Certificate, type KeyLike } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prismadb } from "@/lib/prisma";
import { canonicalEmail } from "@/lib/session-policy";
import { isObjectId } from "@/lib/tenant-policy";

export type SnsKind = "ses" | "sms";
type Binding = { teamId: string; kind: SnsKind };
type Verified = { eventKey: string; teamId: string; kind: SnsKind; message: unknown };
export class SnsError extends Error {
    constructor(public status: number) { super("Inbound notification rejected"); }
}
const topicPattern = /^arn:aws:sns:([a-z]{2}(?:-gov)?-[a-z]+-\d):\d{12}:[A-Za-z0-9_-]{1,256}$/;
function configuredBinding(topic: unknown, kind: SnsKind): { binding: Binding; region: string } {
    let map: any;
    try { map = JSON.parse(process.env.UOC_SNS_TOPIC_MAP || ""); } catch { throw new SnsError(503); }
    if (!map || typeof map !== "object" || Array.isArray(map)) throw new SnsError(503);
    const region = typeof topic === "string" && topic.match(topicPattern)?.[1];
    const binding = typeof topic === "string" && Object.hasOwn(map, topic) ? map[topic] : null;
    if (!region || !binding || binding.kind !== kind || !isObjectId(binding.teamId)) throw new SnsError(403);
    return { binding, region };
}
function certificateUrl(raw: unknown, region: string) {
    if (typeof raw !== "string" || raw.length > 512) throw new SnsError(403);
    let url: URL;
    try { url = new URL(raw); } catch { throw new SnsError(403); }
    if (url.protocol !== "https:" || url.hostname !== `sns.${region}.amazonaws.com` || url.port ||
        url.username || url.password || url.search || url.hash || !/^\/SimpleNotificationService-[A-Fa-f0-9]{32,128}\.pem$/.test(url.pathname)) throw new SnsError(403);
    return url;
}
async function limitedText(stream: ReadableStream<Uint8Array> | null, limit: number) {
    if (!stream) throw new SnsError(400);
    const reader = stream.getReader();
    let length = 0; const chunks: Uint8Array[] = [];
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.byteLength;
            if (length > limit) { await reader.cancel(); throw new SnsError(413); }
            chunks.push(value);
        }
    } finally { reader.releaseLock(); }
    return Buffer.concat(chunks).toString("utf8");
}
async function loadAwsKey(url: URL): Promise<KeyLike> {
    // Only the exact canonical AWS SNS certificate URL from the configured topic region.
    const response = await fetch(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new SnsError(403);
    const cert = new X509Certificate(await limitedText(response.body, 32 * 1024));
    const now = Date.now();
    if (now < Date.parse(cert.validFrom) || now > Date.parse(cert.validTo) || cert.publicKey.asymmetricKeyType !== "rsa") throw new SnsError(403);
    return cert.publicKey;
}
function signedString(body: any) {
    const fields = ["Message", "MessageId", ...(Object.hasOwn(body, "Subject") ? ["Subject"] : []), "Timestamp", "TopicArn", "Type"];
    if (fields.some(f => typeof body[f] !== "string")) throw new SnsError(400);
    return fields.map(f => f + "\n" + body[f] + "\n").join("");
}

/** An optional key loader is only for isolated synthetic tests. HTTP handlers never pass one. */
export async function authenticateSns(req: Request, kind: SnsKind, keyLoader: (url: URL) => Promise<KeyLike> = loadAwsKey): Promise<Verified> {
    const raw = await limitedText(req.body, 512 * 1024);
    let body: any;
    try { body = JSON.parse(raw); } catch { throw new SnsError(400); }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new SnsError(400);
    // Subscription confirmation requires a separate owner-authorized workflow, not arbitrary URL fetch.
    if (body.Type !== "Notification") throw new SnsError(403);
    const { binding, region } = configuredBinding(body.TopicArn, kind);
    if (body.SignatureVersion !== "2" || typeof body.Signature !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.Signature) || body.Signature.length > 2048 ||
        typeof body.MessageId !== "string" || !/^[0-9a-f-]{36}$/i.test(body.MessageId)) throw new SnsError(403);
    const instant = Date.parse(body.Timestamp);
    if (!Number.isFinite(instant) || instant > Date.now() + 300000 || instant < Date.now() - 24*3600000) throw new SnsError(403);
    const string = signedString(body);
    const url = certificateUrl(body.SigningCertURL, region);
    const key = await keyLoader(url);
    if (!verify("RSA-SHA256", Buffer.from(string, "utf8"), key, Buffer.from(body.Signature, "base64"))) throw new SnsError(403);
    let message: unknown;
    try { message = JSON.parse(body.Message); } catch { throw new SnsError(400); }
    const eventKey = createHash("sha256").update(body.TopicArn+"\n"+body.MessageId).digest("hex");
    return { eventKey, teamId: binding.teamId, kind, message };
}

const e164 = (v: unknown) => typeof v === "string" && /^\+[1-9]\d{7,14}$/.test(v) ? v : null;
async function processSms(db: Prisma.TransactionClient, event: Verified) {
    const m = event.message as any;
    const from = e164(m?.originationNumber), to = e164(m?.destinationNumber);
    if (!from || !to || typeof m?.messageBody !== "string" || !m.messageBody.trim() || m.messageBody.length > 4000) return false;
    const config = await db.teamSmsConfig.findFirst({ where: { team_id: event.teamId, phone_number: to } });
    const stop=/^(STOP|STOPALL|UNSUBSCRIBE|CANCEL|END|QUIT)$/i.test(m.messageBody.trim());
    if (!config || (!config.sms_enabled && !stop)) return false;
    if(stop){
        await db.smsPhoneSuppression.upsert({where:{teamId_phone:{teamId:event.teamId,phone:from}},create:{teamId:event.teamId,phone:from,eventKey:event.eventKey},update:{}});
        await db.smsRecipientConsent.updateMany({where:{teamId:event.teamId,phone:from},data:{revokedAt:new Date()}});
        await db.crm_Leads.updateMany({where:{team_id:event.teamId,phone:from},data:{opt_out:true}});
    }
    const leads = await db.crm_Leads.findMany({ where: { team_id: event.teamId, phone: from }, select: { id: true, assigned_to: true }, take: 2 });
    if (leads.length !== 1) return stop;
    const lead = leads[0];
    const owner = lead.assigned_to ? await db.users.findFirst({ where: { id: lead.assigned_to, team_id: event.teamId, userStatus: "ACTIVE" }, select: { id: true } }) : null;
    await db.crm_Lead_Activities.create({ data: {
        lead: lead.id, user: owner?.id, type: "sms_received", direction: "INBOUND", channel: "SMS",
        metadata: { from, to, body: m.messageBody, provider: "AWS_EUM", eventKey: event.eventKey, requiresReview: true }
    } });
    if (/^(STOP|STOPALL|UNSUBSCRIBE|CANCEL|END|QUIT)$/i.test(m.messageBody.trim())) {
        await db.crm_Leads.updateMany({ where: { id: lead.id, team_id: event.teamId, phone: from }, data: { opt_out: true } });
    }
    return true;
}
async function processSes(db: Prisma.TransactionClient, event: Verified) {
    const m = event.message as any;
    const complaint = m?.notificationType === "Complaint";
    if (!complaint && m?.notificationType !== "Bounce") return false;
    const id = m?.mail?.messageId;
    if (typeof id !== "string" || !id || id.length > 500) return false;
    const raw = complaint ? m.complaint?.complainedRecipients : m.bounce?.bouncedRecipients;
    if (!Array.isArray(raw) || raw.length > 100) return false;
    const recipients = new Set(raw.map((r: any) => canonicalEmail(r?.emailAddress)).filter(Boolean));
    if (!recipients.size) return false;
    const clean = id.replace(/^<|>$/g,"");
    const matches = await db.crm_Outreach_Items.findMany({ where: {
        message_id: { in: [id, clean, "<"+clean+">"] }, channel: "EMAIL",
        assigned_campaign: { is: { team_id: event.teamId } }
    }, select: { id: true, campaign: true, lead: true, contact_id: true, candidate_email: true }, take: 2 });
    if (matches.length !== 1) return false;
    const item = matches[0];
    const lead = item.lead ? await db.crm_Leads.findFirst({ where: { id: item.lead, team_id: event.teamId }, select: { id: true, email: true } }) : null;
    const contact = item.contact_id ? await db.crm_Contacts.findFirst({ where: { id: item.contact_id, team_id: event.teamId }, select: { id: true, email: true } }) : null;
    // A broken relation is not authority to update a record elsewhere.
    if ((item.lead && !lead) || (item.contact_id && !contact)) return false;
    const candidates = [canonicalEmail(item.candidate_email), canonicalEmail(lead?.email), canonicalEmail(contact?.email)].filter(Boolean);
    if (!candidates.some(e=>recipients.has(e))) return false;
    const status = complaint ? "complained" : "bounced";
    let changed = 0;
    if (lead && recipients.has(canonicalEmail(lead.email))) changed += (await db.crm_Leads.updateMany({
        where: { id: lead.id, team_id: event.teamId, email: lead.email }, data: { email_status: status, ...(complaint ? { opt_out: true } : {}) }
    })).count;
    if (contact && recipients.has(canonicalEmail(contact.email))) changed += (await db.crm_Contacts.updateMany({
        where: { id: contact.id, team_id: event.teamId, email: contact.email }, data: { email_status: status, ...(complaint ? { email_unsubscribed: true, opt_out: true } : {}) }
    })).count;
    return changed > 0;
}
export async function processVerifiedSns(event: Verified) {
    try {
        return await prismadb.$transaction(async (db: Prisma.TransactionClient) => {
            const team = await db.team.findFirst({ where: { id: event.teamId, status: "ACTIVE" }, select: { id: true } });
            if (!team) throw new SnsError(403);
            await db.inboundWebhookReceipt.create({ data: { eventKey: event.eventKey, teamId: event.teamId, kind: event.kind } });
            const applied = event.kind === "sms" ? await processSms(db, event) : await processSes(db, event);
            await db.systemActivity.create({ data: { team_id: event.teamId, action: applied ? "INBOUND_WEBHOOK_APPLIED" : "INBOUND_WEBHOOK_IGNORED",
                resource: event.kind, details: event.eventKey } });
            return { applied, duplicate: false };
        });
    } catch (err: any) {
        if (err?.code === "P2002" && await prismadb.inboundWebhookReceipt.findUnique({ where: { eventKey: event.eventKey } })) return { applied: false, duplicate: true };
        throw err;
    }
}
