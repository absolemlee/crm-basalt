import { createHash, randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prismadb } from "@/lib/prisma";
import { allowMfaAttempt } from "./mfa-totp";
import { isObjectId } from "./tenant-policy";

const count = 10;
const digest = (code: string) => createHash("sha256").update("uoc-mfa-recovery-v1:" + code).digest("hex");
export function normalizeRecoveryCode(value: unknown) {
    if (typeof value !== "string" || value.length > 40) return null;
    const input = value.trim().toUpperCase();
    if (!/^(?:[A-F0-9]{32}|[A-F0-9]{8}(?:-[A-F0-9]{8}){3})$/.test(input)) return null;
    return input.replace(/-/g, "");
}
export function generateRecoveryCodes() {
    return Array.from({ length: count }, () => randomBytes(16).toString("hex").toUpperCase().match(/.{8}/g)!.join("-"));
}
export function recoveryDigest(value: unknown) {
    const code = normalizeRecoveryCode(value);
    return code ? digest(code) : null;
}
export async function recoveryCodeCount(userId: string) {
    return isObjectId(userId) ? prismadb.mfaRecoveryCode.count({ where: { userId } }) : 0;
}

export async function clearRecoveryState(tx: Prisma.TransactionClient, userId: string) {
    await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
    await tx.mfaRecoveryGrant.deleteMany({ where: { userId } });
}

export async function rotateRecoveryCodes(user: any, revoke = false): Promise<string[] | null> {
    if (!user?.mfaEnabled || (!user.mfaSecret && !user.authenticators?.length)) return null;
    const codes = revoke ? [] : generateRecoveryCodes();
    try {
        await prismadb.$transaction(async (tx: Prisma.TransactionClient) => {
            const changed = await tx.users.updateMany({ where: { id: user.id, session_version: user.session_version, userStatus: "ACTIVE", mfaEnabled: true },
                data: { session_version: { increment: 1 }, mfaBackupCodes: null } });
            if (changed.count !== 1) throw new Error("Account changed");
            await clearRecoveryState(tx, user.id);
            if (codes.length) await tx.mfaRecoveryCode.createMany({ data: codes.map(code => ({ userId: user.id, digest: recoveryDigest(code)! })) });
        });
        return codes;
    } catch { return null; }
}

/** A password or validated provider callback has already been verified. Consume
 * one high-entropy code, revoke all old sessions, and issue a one-use enrollment
 * grant tied to the NEW session version. No code is valid for management. */
export async function consumeRecoveryCode(user: any, value: unknown, step?: any): Promise<number | null> {
    if (!user?.mfaEnabled || user.mustChangePassword || !isObjectId(user.id) || !await allowMfaAttempt(user.id, "recovery")) return null;
    const codeDigest = recoveryDigest(value);
    if (!codeDigest) return null;
    try {
        return await prismadb.$transaction(async (tx: Prisma.TransactionClient) => {
            const removed = await tx.mfaRecoveryCode.deleteMany({ where: { userId: user.id, digest: codeDigest } });
            if (removed.count !== 1) throw new Error("Invalid recovery proof");
            if (step) {
                const pending = await tx.oAuthStepIntent.deleteMany({ where: { id: step.id, tokenHash: step.tokenHash, userId: user.id,
                    identityKey: step.identityKey, sessionVersion: user.session_version, expiresAt: { gt: new Date() } } });
                if (pending.count !== 1) throw new Error("Invalid provider proof");
            }
            const changed = await tx.users.updateMany({ where: { id: user.id, userStatus: "ACTIVE", mfaEnabled: true, mustChangePassword: false,
                session_version: user.session_version }, data: { session_version: { increment: 1 } } });
            if (changed.count !== 1) throw new Error("Account changed");
            const version = user.session_version + 1;
            const state = { sessionVersion: version, expiresAt: new Date(Date.now() + 600_000) };
            await tx.mfaRecoveryGrant.upsert({ where: { userId: user.id }, create: { userId: user.id, ...state }, update: state });
            return version;
        });
    } catch { return null; }
}

export async function hasRecoveryEnrollmentGrant(user: any) {
    if (!user?.mfaEnabled) return false;
    return !!await prismadb.mfaRecoveryGrant.findFirst({ where: { userId: user.id, sessionVersion: user.session_version, expiresAt: { gt: new Date() } } });
}
export async function consumeRecoveryEnrollmentGrant(user: any) {
    if (!user?.mfaEnabled) return false;
    const removed = await prismadb.mfaRecoveryGrant.deleteMany({ where: { userId: user.id, sessionVersion: user.session_version, expiresAt: { gt: new Date() } } });
    return removed.count === 1;
}
