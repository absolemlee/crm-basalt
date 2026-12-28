import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { isObjectId } from "./tenant-policy";

const prefix = "uoc-totp-v1";
const keyIdPattern = /^[A-Za-z0-9_-]{1,32}$/;
const seedPattern = /^[A-Z2-7]{16,128}$/;
const encoded = (value: string, length?: number) => {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid TOTP encryption envelope");
    const bytes = Buffer.from(value, "base64url");
    if (bytes.toString("base64url") !== value || (length !== undefined && bytes.length !== length)) throw new Error("Invalid TOTP encryption envelope");
    return bytes;
};
function keyring() {
    const active = process.env.UOC_TOTP_ACTIVE_KEY;
    if (!active || !keyIdPattern.test(active) || !process.env.UOC_TOTP_KEYS) throw new Error("TOTP encryption not configured");
    const keys: unknown = JSON.parse(process.env.UOC_TOTP_KEYS);
    if (!keys || typeof keys !== "object" || Array.isArray(keys)) throw new Error("Invalid TOTP keyring");
    const map = new Map<string, Buffer>();
    for (const [id, value] of Object.entries(keys)) {
        if (!keyIdPattern.test(id) || typeof value !== "string") throw new Error("Invalid TOTP keyring");
        map.set(id, encoded(value, 32));
    }
    if (!map.has(active)) throw new Error("Active TOTP key unavailable");
    return { active, map };
}
const aad = (userId: string, keyId: string) => Buffer.from(JSON.stringify([prefix, userId, keyId]), "utf8");
export function encryptTotpSecret(userId: string, secret: string): string {
    if (!isObjectId(userId) || !seedPattern.test(secret)) throw new Error("Invalid TOTP secret");
    const { active, map } = keyring(), iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", map.get(active)!, iv);
    cipher.setAAD(aad(userId, active));
    const data = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
    return [prefix, active, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

/** Return only to the server verifier. No key, malformed ciphertext, wrong user,
 * unknown version, and failed authentication all fail closed. Legacy plaintext
 * is accepted only with a configured keyring and can then be migrated on proof. */
export function decryptTotpSecret(userId: string, value: unknown): { secret: string; needsRewrite: boolean } | null {
    try {
        if (!isObjectId(userId) || typeof value !== "string" || value.length > 512) return null;
        const { active, map } = keyring();
        if (seedPattern.test(value)) {
            if (process.env.UOC_TOTP_ALLOW_LEGACY !== "true") return null;
            return { secret: value, needsRewrite: true };
        }
        const [version, id, iv, tag, data, extra] = value.split(".");
        if (version !== prefix || extra !== undefined || !keyIdPattern.test(id || "") || !map.has(id)) return null;
        const ciphertext = encoded(data);
        if (ciphertext.length < 16 || ciphertext.length > 128) return null;
        const decipher = createDecipheriv("aes-256-gcm", map.get(id)!, encoded(iv, 12));
        decipher.setAAD(aad(userId, id));
        decipher.setAuthTag(encoded(tag, 16));
        const secret = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
        return seedPattern.test(secret) ? { secret, needsRewrite: id !== active } : null;
    } catch { return null; }
}
