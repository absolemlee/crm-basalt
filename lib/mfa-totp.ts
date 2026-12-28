import { prismadb } from "@/lib/prisma";
import { decryptTotpSecret, encryptTotpSecret } from "./totp-secret-store";
import { verifyTotpTimeStep } from "@/lib/mfa-utils";
import { isObjectId } from "@/lib/tenant-policy";

/** DB-backed bounded per-account window shared by replicas; no external service or fallback. */
export async function allowMfaAttempt(userId: string, purpose: "totp" | "management" | "oauth-passkey" | "recovery"): Promise<boolean> {
    if (!isObjectId(userId)) return false;
    const key = userId + ":" + purpose + "-attempts";
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 60_000);
    const reset = await prismadb.mfaChallenge.updateMany({ where: { key, expiresAt: { lte: now } }, data: { attempts: 1, expiresAt } });
    if (reset.count === 1) return true;
    const increment = await prismadb.mfaChallenge.updateMany({ where: { key, expiresAt: { gt: now }, attempts: { lt: 5 } }, data: { attempts: { increment: 1 } } });
    if (increment.count === 1) return true;
    try {
        await prismadb.mfaChallenge.create({ data: { key, value: "rate-window", sessionVersion: 0, attempts: 1, expiresAt } });
        return true;
    } catch (error: any) {
        if (error?.code === "P2002") return false;
        throw error;
    }
}

export async function consumeTotpCode(user: any, token: unknown): Promise<boolean> {
    if (!user?.mfaEnabled || !user.mfaSecret || !await allowMfaAttempt(user.id, "totp")) return false;
    const stored = decryptTotpSecret(user.id, user.mfaSecret);
    if (!stored) return false;
    const step = await verifyTotpTimeStep(token, stored.secret);
    if (step === null) return false;
    let encrypted: string | undefined;
    try { if (stored.needsRewrite) encrypted = encryptTotpSecret(user.id, stored.secret); } catch { return false; }
    const accepted = await prismadb.users.updateMany({
        where: { id: user.id, userStatus: "ACTIVE", mfaEnabled: true, session_version: user.session_version, mfaSecret: user.mfaSecret,
            OR: [{ mfaTotpLastStep: { isSet: false } }, { mfaTotpLastStep: null }, { mfaTotpLastStep: { lt: step } }] },
        data: { mfaTotpLastStep: step, ...(encrypted ? { mfaSecret: encrypted } : {}) },
    });
    return accepted.count === 1;
}
