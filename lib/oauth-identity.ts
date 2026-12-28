import type { Prisma } from "@prisma/client";
import { prismadb } from "@/lib/prisma";
import { hashOAuthValue, validLinkToken } from "./oauth-policy";
import { requiresPrivilegedMfa } from "./privileged-mfa-policy";
import { oauthMaySignIn } from "./session-policy";
import { isPlatformPrincipal } from "./tenant-policy";

export const LINK_COOKIE = process.env.NEXTAUTH_URL?.startsWith("https://") ? "__Host-uoc-oauth-link" : "uoc-oauth-link";
export async function readLinkedOAuthUser(identityKey: string) {
    const link = await prismadb.oAuthIdentity.findUnique({ where: { identityKey } });
    if (!link) return null;
    const user = await prismadb.users.findUnique({ where: { id: link.userId }, include: { assigned_team: true, authenticators: true } });
    if (!user || user.userStatus !== "ACTIVE" || user.mustChangePassword ||
        !Number.isSafeInteger(user.session_version) || user.session_version < 1 ||
        (user.team_id && user.assigned_team?.status !== "ACTIVE" && !isPlatformPrincipal(user))) return null;
    return user;
}
export async function resolveOAuthUser(identityKey: string) {
    const user = await readLinkedOAuthUser(identityKey);
    // Direct OAuth login must not replace any local factor or privileged MFA.
    if (!user || !oauthMaySignIn(user) || user.mfaSecret || user.authenticators.length || requiresPrivilegedMfa(user)) return null;
    return user;
}

export async function stageOAuthLink(token: unknown, provider: string, namespace: string, identityKey: string) {
    if (!validLinkToken(token)) return false;
    const intent = await prismadb.oAuthLinkIntent.findUnique({ where: { tokenHash: hashOAuthValue(token) } });
    if (!intent || intent.provider !== provider || intent.namespace !== namespace || intent.expiresAt <= new Date() || intent.identityKey) return false;
    const actor = await prismadb.users.findUnique({ where: { id: intent.userId }, select: { userStatus: true, session_version: true, mustChangePassword: true } });
    if (!actor || actor.userStatus !== "ACTIVE" || actor.mustChangePassword || actor.session_version !== intent.sessionVersion) return false;
    const changed = await prismadb.oAuthLinkIntent.updateMany({ where: {
        id: intent.id, provider, namespace, sessionVersion: intent.sessionVersion, expiresAt: { gt: new Date() },
        OR: [{ identityKey: null }, { identityKey: { isSet: false } }]
    }, data: { identityKey } });
    return changed.count === 1;
}

export async function completeOAuthLink(token: unknown, userId: string, version: number, namespace: string) {
    if (!validLinkToken(token)) return false;
    try {
        return await prismadb.$transaction(async (tx: Prisma.TransactionClient) => {
            const intent = await tx.oAuthLinkIntent.findUnique({ where: { tokenHash: hashOAuthValue(token) } });
            if (!intent || intent.userId !== userId || intent.sessionVersion !== version || intent.namespace !== namespace ||
                !intent.identityKey || intent.expiresAt <= new Date()) return false;
            const user = await tx.users.findUnique({ where: { id: userId }, select: { userStatus: true, mustChangePassword: true, session_version: true } });
            if (!user || user.userStatus !== "ACTIVE" || user.mustChangePassword || user.session_version !== version) return false;
            const removed = await tx.oAuthLinkIntent.deleteMany({ where: { id: intent.id, userId, sessionVersion: version, identityKey: intent.identityKey, expiresAt: { gt: new Date() } } });
            if (removed.count !== 1) throw new Error("Link intent changed");
            await tx.oAuthIdentity.create({ data: { userId, provider: intent.provider, identityKey: intent.identityKey } });
            await tx.users.update({ where: { id: userId, session_version: version, userStatus: "ACTIVE" }, data: { session_version: { increment: 1 } } });
            return true;
        });
    } catch { return false; }
}
