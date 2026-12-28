import { randomBytes } from "node:crypto";
import { prismadb } from "@/lib/prisma";
import { hashOAuthValue, validLinkToken } from "./oauth-policy";
import { readLinkedOAuthUser } from "./oauth-identity";
import { consumeRecoveryCode } from "./mfa-recovery";
import { allowMfaAttempt, consumeTotpCode } from "./mfa-totp";
import { getWebAuthnAuthenticationOptions, verifyWebAuthnAuthentication } from "./mfa-utils";

export const STEP_COOKIE = process.env.NEXTAUTH_URL?.startsWith("https://") ? "__Host-uoc-oauth-step" : "uoc-oauth-step";
export const STEP_TTL = 300;
type NamespaceLookup = (provider: string) => string | null;

export function stepMethods(user: any): string[] {
    if (!user?.mfaEnabled) return [];
    return [...(user.mfaSecret ? ["TOTP"] : []), ...(user.authenticators?.length > 0 ? ["WEBAUTHN"] : [])];
}

/** Invoke only after an actual validated NextAuth provider callback. */
export async function issueOAuthStep(identityKey: string, provider: string, namespace: string) {
    const user = await readLinkedOAuthUser(identityKey);
    if (!user || !stepMethods(user).length) return null;
    const token = randomBytes(32).toString("base64url");
    const state = { tokenHash: hashOAuthValue(token), identityKey, provider, namespace,
        sessionVersion: user.session_version, expiresAt: new Date(Date.now() + STEP_TTL * 1000), challengeHash: null, receiptHash: null };
    await prismadb.oAuthStepIntent.upsert({ where: { userId: user.id }, create: { userId: user.id, ...state }, update: state });
    return token;
}

export async function readOAuthStep(token: unknown, lookup: NamespaceLookup) {
    if (!validLinkToken(token)) return null;
    const intent = await prismadb.oAuthStepIntent.findUnique({ where: { tokenHash: hashOAuthValue(token) } });
    if (!intent || intent.expiresAt <= new Date() || lookup(intent.provider) !== intent.namespace) return null;
    const user = await readLinkedOAuthUser(intent.identityKey);
    if (!user || user.id !== intent.userId || user.session_version !== intent.sessionVersion || !stepMethods(user).length) return null;
    return { intent, user };
}
const unchanged = (intent: any) => ({ id: intent.id, tokenHash: intent.tokenHash, sessionVersion: intent.sessionVersion, identityKey: intent.identityKey, expiresAt: { gt: new Date() } });

export async function oauthPasskeyOptions(token: unknown, lookup: NamespaceLookup) {
    const step = await readOAuthStep(token, lookup);
    if (!step || !stepMethods(step.user).includes("WEBAUTHN") || !await allowMfaAttempt(step.user.id, "oauth-passkey")) return null;
    const options = await getWebAuthnAuthenticationOptions(step.user.id);
    const changed = await prismadb.oAuthStepIntent.updateMany({ where: unchanged(step.intent), data: { challengeHash: hashOAuthValue(options.challenge), receiptHash: null } });
    return changed.count === 1 ? options : null;
}

export async function oauthPasskeyVerify(token: unknown, lookup: NamespaceLookup, challenge: unknown, body: any) {
    const step = await readOAuthStep(token, lookup);
    if (!step || typeof challenge !== "string" || challenge.length > 256 || !body || typeof body.id !== "string" ||
        !await allowMfaAttempt(step.user.id, "oauth-passkey")) return null;
    const authenticator = step.user.authenticators.find((a: any) => a.credentialID === body.id);
    if (!authenticator) return null;
    const matched = await prismadb.oAuthStepIntent.updateMany({ where: { ...unchanged(step.intent), challengeHash: hashOAuthValue(challenge) }, data: { challengeHash: null } });
    if (matched.count !== 1) return null;
    const result = await verifyWebAuthnAuthentication(body, { challenge }, authenticator);
    if (!result.verified || !result.authenticationInfo) return null;
    const updated = await prismadb.authenticator.updateMany({ where: { id: authenticator.id, userId: step.user.id, counter: authenticator.counter }, data: { counter: result.authenticationInfo.newCounter } });
    if (updated.count !== 1) return null;
    const receipt = randomBytes(32).toString("base64url");
    const staged = await prismadb.oAuthStepIntent.updateMany({ where: { ...unchanged(step.intent), challengeHash: null }, data: { receiptHash: hashOAuthValue(receipt) } });
    return staged.count === 1 ? receipt : null;
}

/** The credential callback consumes the browser-bound verified provider intent
 * AND a local factor. Never accept a client-supplied local user or subject. */
export async function consumeOAuthStep(token: unknown, lookup: NamespaceLookup, code: unknown, receipt: unknown, recoveryCode?: unknown) {
    const step = await readOAuthStep(token, lookup);
    if (!step) return null;
    if (typeof recoveryCode === "string" && recoveryCode.length) {
        const version = await consumeRecoveryCode(step.user, recoveryCode, step.intent);
        if (!version) return null;
        const current = await readLinkedOAuthUser(step.intent.identityKey);
        return current && current.id === step.user.id && current.session_version === version && stepMethods(current).length
            ? { user: current, identityKey: step.intent.identityKey, recovered: true } : null;
    }
    let receiptPredicate = {};
    if (typeof code === "string" && code.length) {
        if (!await consumeTotpCode(step.user, code)) return null;
    } else if (validLinkToken(receipt) && stepMethods(step.user).includes("WEBAUTHN")) {
        receiptPredicate = { receiptHash: hashOAuthValue(receipt) };
    } else return null;
    const removed = await prismadb.oAuthStepIntent.deleteMany({ where: { ...unchanged(step.intent), ...receiptPredicate } });
    if (removed.count !== 1) return null;
    const current = await readLinkedOAuthUser(step.intent.identityKey);
    return current && current.id === step.user.id && current.session_version === step.intent.sessionVersion &&
        stepMethods(current).length ? { user: current, identityKey: step.intent.identityKey, recovered: false } : null;
}

export async function cancelOAuthStep(token: unknown) {
    if (validLinkToken(token)) await prismadb.oAuthStepIntent.deleteMany({ where: { tokenHash: hashOAuthValue(token) } });
}
