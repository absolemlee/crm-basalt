import { hash as bcryptHash, compare as bcryptCompare } from "bcryptjs";
import { createHash } from "crypto";

/**
 * NIST 800-63B Compliance Helper
 * bcrypt has a 72-character limit. To support long passphrases (up to 128+),
 * we pre-hash the password with SHA-256 before passing it to bcrypt.
 * This ensures "No Truncation" (NIST requirement).
 */

function preHash(password: string): string {
    return createHash("sha256").update(password).digest("hex");
}

export async function hashPassword(password: string): Promise<string> {
    const hashedForBcrypt = preHash(password);
    return await bcryptHash(hashedForBcrypt, 12);
}

export async function comparePassword(password: string, hashed: string): Promise<boolean> {
    // 1. Try new NIST 2026 format (Pre-hashed SHA-256 + Bcrypt)
    const hashedForBcrypt = preHash(password);
    const ok = await bcryptCompare(hashedForBcrypt, hashed);
    if (ok) return true;

    // 2. Fallback to legacy direct Bcrypt (for users who haven't reset since the transition)
    return Buffer.byteLength(password, "utf8") <= 72 && await bcryptCompare(password, hashed);
}


// Public credential paths perform equivalent bcrypt work if the account is
// absent or lacks a password. This dummy hash is not an account credential.
const DUMMY_PASSWORD_HASH = "$2b$12$vVZz4jJErIGv0Hq.s9gXP.J2NZxDIQ3/FzTko//puXY2asF78naTm";
export async function verifyCredentialPassword(password: string, stored: unknown): Promise<boolean> {
    const hasPassword = typeof stored === "string" && /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(stored);
    const valid = await comparePassword(password, hasPassword ? stored as string : DUMMY_PASSWORD_HASH);
    return hasPassword && valid;
}
