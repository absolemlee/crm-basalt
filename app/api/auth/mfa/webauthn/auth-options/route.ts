import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { getWebAuthnAuthenticationOptions } from "@/lib/mfa-utils";
import { issueMfaChallenge } from "@/lib/mfa-challenge";
import { canonicalEmail } from "@/lib/session-policy";
import { comparePassword } from "@/lib/password-utils";

export async function POST(req: Request) {
    try {
        const { email, password } = await req.json();
        const normalized = canonicalEmail(email);
        const denied = () => NextResponse.json({ error: "MFA authentication unavailable" }, { status: 400 });
        if (!normalized || typeof password !== "string" || !password.trim() || password.length > 1024) return denied();
        const user = await prismadb.users.findUnique({ where: { email: normalized }, include: { authenticators: true } });
        if (!user || user.userStatus !== "ACTIVE" || !user.mfaEnabled || !user.password ||
            !user.authenticators.length || !(await comparePassword(password.trim(), user.password))) return denied();
        const options = await getWebAuthnAuthenticationOptions(user.id);
        await issueMfaChallenge(user.id, user.session_version, "webauthn-auth", options.challenge);
        return NextResponse.json(options, { headers: { "Cache-Control": "no-store" } });
    } catch {
        return NextResponse.json({ error: "MFA authentication unavailable" }, { status: 400 });
    }
}
