import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getWebAuthnRegistrationOptions } from "@/lib/mfa-utils";
import { prismadb } from "@/lib/prisma";
import { issueMfaChallenge } from "@/lib/mfa-challenge";

export async function GET() {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id || session.user.mustChangePassword) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const user = await prismadb.users.findUnique({ where: { id: session.user.id } });
    if (!user || user.userStatus !== "ACTIVE" || user.session_version !== session.user.session_version) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const options = await getWebAuthnRegistrationOptions(user.id, user.email);
    await issueMfaChallenge(user.id, user.session_version, "webauthn-register", options.challenge);
    return NextResponse.json(options, { headers: { "Cache-Control": "no-store" } });
}
