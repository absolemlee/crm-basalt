import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { verifyWebAuthnAuthentication } from "@/lib/mfa-utils";
import { consumeMfaChallenge, issueMfaReceipt } from "@/lib/mfa-challenge";
import { canonicalEmail } from "@/lib/session-policy";

export async function POST(req: Request) {
    const denied = () => NextResponse.json({ error: "WebAuthn verification failed" }, { status: 400 });
    try {
        const { body, challenge, email } = await req.json();
        const normalized = canonicalEmail(email);
        if (!normalized || !body || typeof body.id !== "string") return denied();
        const user = await prismadb.users.findUnique({ where: { email: normalized }, include: { authenticators: true } });
        if (!user || user.userStatus !== "ACTIVE" || !user.mfaEnabled) return denied();
        const authenticator = user.authenticators.find((a: any) => a.credentialID === body.id);
        if (!authenticator || !(await consumeMfaChallenge(user.id, user.session_version, "webauthn-auth", challenge))) return denied();
        // The supplied challenge has been matched to and atomically consumed from
        // server storage; a caller cannot select an arbitrary expected challenge.
        const verification = await verifyWebAuthnAuthentication(body, { challenge }, authenticator);
        if (!verification.verified || !verification.authenticationInfo) return denied();
        const updated = await prismadb.authenticator.updateMany({
            where: { id: authenticator.id, userId: user.id, counter: authenticator.counter },
            data: { counter: verification.authenticationInfo.newCounter },
        });
        if (updated.count !== 1) return denied();
        const mfaToken = await issueMfaReceipt(user.id, user.session_version);
        return NextResponse.json({ success: true, mfaToken }, { headers: { "Cache-Control": "no-store" } });
    } catch {
        return denied();
    }
}
