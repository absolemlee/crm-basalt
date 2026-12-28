import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { verifyWebAuthnRegistration } from "@/lib/mfa-utils";
import { prismadb } from "@/lib/prisma";
import { consumeMfaChallenge } from "@/lib/mfa-challenge";

export async function POST(req: Request) {
    try {
        const session = await getServerSession(authOptions);
        if (!session?.user?.id || session.user.mustChangePassword) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        const user = await prismadb.users.findUnique({ where: { id: session.user.id } });
        if (!user || user.userStatus !== "ACTIVE" || user.session_version !== session.user.session_version) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        const { body, challenge } = await req.json();
        if (!body || !(await consumeMfaChallenge(user.id, user.session_version, "webauthn-register", challenge))) {
            return NextResponse.json({ error: "Verification failed" }, { status: 400 });
        }
        const verification = await verifyWebAuthnRegistration(body, { challenge });
        if (!verification.verified || !verification.authenticator) return NextResponse.json({ error: "Verification failed" }, { status: 400 });
        const authenticator = verification.authenticator;
        await prismadb.$transaction(async (tx: any) => {
            const updated = await tx.users.updateMany({
                where: { id: user.id, session_version: user.session_version, userStatus: "ACTIVE" },
                data: { session_version: { increment: 1 }, mfaEnabled: true, mfaMethod: user.mfaSecret ? "TOTP" : "WEBAUTHN" },
            });
            if (updated.count !== 1) throw new Error("Identity changed");
            await tx.authenticator.create({ data: { ...authenticator, userId: user.id } });
        });
        return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
    } catch {
        return NextResponse.json({ error: "WebAuthn registration verification failed" }, { status: 400 });
    }
}
