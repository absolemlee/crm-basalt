import { createHash, randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prismadb } from "@/lib/prisma";
import { resolveMailboxActor, verifyMailboxActor, type MailboxActor } from "@/lib/mailbox-sync";
import { encryptSecret } from "@/lib/encryption";

export type MailboxProvider = "google" | "microsoft";
export type MailboxConfig = { clientId: string; clientSecret: string; redirectUri: string; tenantId?: string };
export type ClaimedMailbox = { actor: MailboxActor; provider: MailboxProvider; namespace: string; stateHash: string; verifier: string };

const digest = (v: string) => createHash("sha256").update(v).digest("hex");
export const pkceChallenge = (v: string) => createHash("sha256").update(v).digest("base64url");
const opaque = () => randomBytes(32).toString("base64url");
const validOpaque = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v);
const TTL = 10 * 60 * 1000;

export function mailboxOrigin(): string {
    const raw = process.env.NEXTAUTH_URL || process.env.NEXT_PUBLIC_APP_URL;
    if (!raw) throw new Error("Mailbox OAuth origin is not configured");
    const url = new URL(raw);
    if (url.username || url.password || url.search || url.hash ||
        !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost","127.0.0.1","[::1]"].includes(url.hostname)))) throw new Error("Invalid mailbox OAuth origin");
    return url.origin;
}
export function mailboxRedirect(provider: MailboxProvider): string {
    const origin = mailboxOrigin();
    const fallback = origin + (provider === "google" ? "/api/google/callback" : "/api/microsoft/callback");
    const url = new URL(provider === "google" ? process.env.GMAIL_REDIRECT_URI || fallback : fallback);
    const allowed = provider === "google" ? ["/api/google/callback","/api/gmail/callback"] : ["/api/microsoft/callback"];
    if (url.origin !== origin || !allowed.includes(url.pathname) || url.search || url.hash || url.username || url.password) throw new Error("Invalid mailbox redirect URI");
    return url.toString();
}
export function connectionNamespace(provider: MailboxProvider, config: MailboxConfig): string {
    if (!config.clientId || !config.clientSecret || config.redirectUri !== mailboxRedirect(provider)) throw new Error("Mailbox OAuth config unavailable");
    if (provider === "microsoft" && !/^(common|organizations|consumers|[0-9a-fA-F-]{36}|[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)$/.test(config.tenantId || "")) throw new Error("Invalid Microsoft tenant");
    return digest(JSON.stringify([provider, config.clientId, config.tenantId || "", config.redirectUri]));
}
export function connectionCookie(provider: MailboxProvider) {
    const secure = mailboxOrigin().startsWith("https:");
    return { name: (secure ? "__Host-" : "") + "uoc-mailbox-" + provider, options: { httpOnly: true, secure, sameSite: "lax" as const, path: "/", maxAge: TTL / 1000 } };
}

/** Browser routes must resolve the current strict session, never a request user ID. */
export async function mailboxBrowserActor(): Promise<MailboxActor | null> {
    const { getServerSession } = await import("next-auth");
    const { authOptions } = await import("@/lib/auth");
    const { getCurrentUserTeamId } = await import("@/lib/team-utils");
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) return null;
    const [context, actor] = await Promise.all([getCurrentUserTeamId(), resolveMailboxActor(session.user.id)]);
    if (!actor || !context || context.isImpersonating || context.teamId !== actor.teamId || session.user.session_version !== actor.version) return null;
    return actor;
}

export async function issueMailboxConnection(actor: MailboxActor, provider: MailboxProvider, config: MailboxConfig) {
    await verifyMailboxActor(actor);
    const namespace = connectionNamespace(provider, config);
    const state = opaque(), verifier = opaque();
    const data = { teamId: actor.teamId, sessionVersion: actor.version, namespace, stateHash: digest(state), verifierHash: digest(verifier),
        claimed: false, expiresAt: new Date(Date.now() + TTL) };
    await prismadb.mailboxConnectionIntent.upsert({ where: { userId_provider: { userId: actor.userId, provider } },
        create: { ...data, userId: actor.userId, provider }, update: data });
    return { state, verifier, challenge: pkceChallenge(verifier) };
}

export async function claimMailboxConnection(actor: MailboxActor, provider: MailboxProvider, config: MailboxConfig, state: string | null, verifier: string | null, callbackPath: string): Promise<ClaimedMailbox | null> {
    if (!validOpaque(state) || !validOpaque(verifier) || callbackPath !== new URL(config.redirectUri).pathname) return null;
    await verifyMailboxActor(actor);
    const namespace = connectionNamespace(provider, config);
    const stateHash = digest(state);
    const claimed = await prismadb.mailboxConnectionIntent.updateMany({ where: {
        userId: actor.userId, teamId: actor.teamId, sessionVersion: actor.version, provider, namespace, stateHash,
        verifierHash: digest(verifier), claimed: false, expiresAt: { gt: new Date() },
    }, data: { claimed: true } });
    return claimed.count === 1 ? { actor, provider, namespace, stateHash, verifier } : null;
}

export function requireMailboxEncryption() {
    if (!/^[a-f0-9]{64}$/i.test(process.env.ENCRYPTION_MASTER_KEY || "")) throw new Error("Mailbox token encryption unavailable");
}

/** Complete the already-claimed flow, atomically releasing intent and storing only fresh complete token pairs.
 * A replaced/revoked/expired intent or account change prevents persistence after exchange.
 */
export async function finishMailboxConnection(claim: ClaimedMailbox, config: MailboxConfig, tokens: { accessToken: string; refreshToken: string; scope?: string; expiryDate?: Date }) {
    if (connectionNamespace(claim.provider, config) !== claim.namespace) throw new Error("Mailbox configuration changed");
    if (!tokens.accessToken || !tokens.refreshToken || tokens.accessToken.startsWith("aes256gcm:") || tokens.refreshToken.startsWith("aes256gcm:")) throw new Error("Complete mailbox consent required");
    requireMailboxEncryption();
    const actor = claim.actor;
    const data = { access_token: encryptSecret(tokens.accessToken)!, refresh_token: encryptSecret(tokens.refreshToken)!,
        scope: tokens.scope, expiry_date: tokens.expiryDate, updatedAt: new Date() };
    return await prismadb.$transaction(async (db: Prisma.TransactionClient) => {
        const current = await resolveMailboxActor(actor.userId, db);
        if (!current || current.teamId !== actor.teamId || current.version !== actor.version || current.isAdmin !== actor.isAdmin) throw new Error("Mailbox actor changed");
        const consumed = await db.mailboxConnectionIntent.deleteMany({ where: { userId: actor.userId, teamId: actor.teamId, sessionVersion: actor.version,
            provider: claim.provider, namespace: claim.namespace, stateHash: claim.stateHash, verifierHash: digest(claim.verifier), claimed: true, expiresAt: { gt: new Date() } } });
        if (consumed.count !== 1) throw new Error("Mailbox connection intent invalid");
        if (claim.provider === "google") {
            const existing = await db.gmail_Tokens.findFirst({ where: { user: actor.userId, provider: "google" }, orderBy: { updatedAt: "desc" } });
            if (existing) await db.gmail_Tokens.update({ where: { id: existing.id, user: actor.userId, provider: "google" }, data: { ...data, historyId: null, webhook_resource_id: null, webhook_expires_at: null } });
            else await db.gmail_Tokens.create({ data: { ...data, user: actor.userId, provider: "google" } });
        } else {
            const existing = await db.microsoft_Tokens.findFirst({ where: { user: actor.userId, provider: "microsoft" }, orderBy: { updatedAt: "desc" } });
            if (existing) await db.microsoft_Tokens.update({ where: { id: existing.id, user: actor.userId, provider: "microsoft" }, data: { ...data, deltaLink: null, subscription_id: null, subscription_expires_at: null } });
            else await db.microsoft_Tokens.create({ data: { ...data, user: actor.userId, provider: "microsoft" } });
        }
        await db.systemActivity.create({ data: { userId: actor.userId, team_id: actor.teamId, action: "MAILBOX_CONNECTED", resource: claim.provider } });
    });
}
