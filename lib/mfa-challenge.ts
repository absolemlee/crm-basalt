import { createHash, randomBytes } from "node:crypto";
import { prismadb } from "@/lib/prisma";
import { isObjectId } from "@/lib/tenant-policy";

type Purpose = "webauthn-auth" | "webauthn-register" | "webauthn-receipt" | "totp-register";
const keyFor = (id: string, purpose: Purpose) => id + ":" + purpose;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const valid = (value: unknown): value is string =>
    typeof value === "string" && /^[A-Za-z0-9_-]{32,256}$/.test(value);
const validActor = (id: string, version: number) => isObjectId(id) && Number.isSafeInteger(version) && version >= 1;

/** Server-held single-use, purpose and revocation-version-bound challenge.
 * Store only a digest, not bearer proof material. Replacement invalidates prior options. */
export async function issueMfaChallenge(id: string, version: number, purpose: Purpose, value: string, ttlSeconds = 120) {
    if (!validActor(id, version) || !valid(value)) throw new Error("Invalid MFA challenge");
    const key = keyFor(id, purpose);
    const state = { value: digest(value), sessionVersion: version, expiresAt: new Date(Date.now() + ttlSeconds * 1000) };
    await prismadb.mfaChallenge.upsert({ where: { key }, create: { key, ...state }, update: state });
}

/** Atomic conditional delete is required even when a passkey counter is zero. */
export async function consumeMfaChallenge(id: string, version: number, purpose: Purpose, value: unknown): Promise<boolean> {
    if (!validActor(id, version) || !valid(value)) return false;
    const result = await prismadb.mfaChallenge.deleteMany({
        where: { key: keyFor(id, purpose), value: digest(value), sessionVersion: version, expiresAt: { gt: new Date() } }
    });
    return result.count === 1;
}

export async function issueMfaReceipt(id: string, version: number): Promise<string> {
    const receipt = randomBytes(32).toString("base64url");
    await issueMfaChallenge(id, version, "webauthn-receipt", receipt);
    return receipt;
}
