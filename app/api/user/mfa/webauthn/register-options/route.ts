import { NextResponse } from "next/server";
import { accountHandler } from "@/lib/account-access";
import { currentMfaUser, requireMfaReauthentication } from "@/lib/mfa-management";
import { getWebAuthnRegistrationOptions } from "@/lib/mfa-utils";
import { issueMfaChallenge } from "@/lib/mfa-challenge";
export async function POST(req: Request) {
    return accountHandler(async () => {
        const user = await currentMfaUser(true);
        await requireMfaReauthentication(user, await req.json(), true);
        const options = await getWebAuthnRegistrationOptions(user.id, user.email);
        await issueMfaChallenge(user.id, user.session_version, "webauthn-register", options.challenge);
        return NextResponse.json(options, { headers: { "Cache-Control": "no-store" } });
    });
}
