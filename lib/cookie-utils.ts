import { SignJWT, jwtVerify } from "jose";
import { isObjectId } from "@/lib/tenant-policy";

const issuer = "uoc-tenant-context";
const audience = "uoc-tenant-switch";

function signingSecret(): Uint8Array {
    const secret = process.env.NEXTAUTH_SECRET || process.env.JWT_SECRET;
    if (!secret) throw new Error("Tenant-context signing is not configured");
    return new TextEncoder().encode(secret);
}

export async function signImpersonatedTeamId(teamId: string, userId: string): Promise<string> {
    if (!isObjectId(teamId) || !isObjectId(userId)) throw new Error("Invalid tenant context");
    return new SignJWT({ teamId })
        .setProtectedHeader({ alg: "HS256" })
        .setSubject(userId)
        .setIssuer(issuer)
        .setAudience(audience)
        .setIssuedAt()
        .setExpirationTime("8h")
        .sign(signingSecret());
}

export async function verifyImpersonatedTeamId(token: string, userId: string): Promise<string | null> {
    try {
        if (!isObjectId(userId)) return null;
        const { payload } = await jwtVerify(token, signingSecret(), {
            algorithms: ["HS256"], issuer, audience, subject: userId,
        });
        return isObjectId(payload.teamId) ? payload.teamId : null;
    } catch {
        return null;
    }
}
