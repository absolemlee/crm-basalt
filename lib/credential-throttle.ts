import { createHmac } from "node:crypto";
import { prismadb } from "@/lib/prisma";
import { canonicalEmail } from "./session-policy";

export const CREDENTIAL_WINDOW_MS = 60_000;
export const CREDENTIAL_LIMIT = 12;
/** Separate known and unknown account attempts have identical bucket policy.
 * Retain only keyed digest, bounded window count and expiry. No external fallback. */
export function credentialAttemptKey(email: unknown): string | null {
    const normalized = canonicalEmail(email), secret = process.env.JWT_SECRET;
    if (!normalized || !secret) return null;
    return createHmac("sha256", secret).update("uoc-credential-window-v1:" + normalized).digest("hex");
}
export async function allowCredentialAttempt(email: unknown): Promise<boolean> {
    const key = credentialAttemptKey(email);
    if (!key) return false;
    const now = new Date(), expiresAt = new Date(now.getTime() + CREDENTIAL_WINDOW_MS);
    try {
        // Bounded indexed pruning avoids indefinite accumulation of guessed users.
        const expired = await prismadb.credentialAttempt.findMany({ where: { expiresAt: { lte: now } }, orderBy: { expiresAt: "asc" }, take: 20, select: { id: true } });
        if (expired.length) await prismadb.credentialAttempt.deleteMany({ where: { id: { in: expired.map((row: {id:string}) => row.id) }, expiresAt: { lte: now } } });
        const reset = await prismadb.credentialAttempt.updateMany({ where: { key, expiresAt: { lte: now } }, data: { attempts: 1, expiresAt } });
        if (reset.count === 1) return true;
        const increment = await prismadb.credentialAttempt.updateMany({ where: { key, expiresAt: { gt: now }, attempts: { lt: CREDENTIAL_LIMIT } }, data: { attempts: { increment: 1 } } });
        if (increment.count === 1) return true;
        try {
            await prismadb.credentialAttempt.create({ data: { key, attempts: 1, expiresAt } });
            return true;
        } catch (error: any) {
            if (error?.code === "P2002") return false;
            throw error;
        }
    } catch { return false; }
}
