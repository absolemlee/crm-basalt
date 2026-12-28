import { NextResponse } from "next/server";
import { accountHandler } from "@/lib/account-access";
import { currentMfaUser, requireMfaReauthentication } from "@/lib/mfa-management";
import { generateTotpSecret, getTotpAuthUrl, generateQrCodeDataUrl } from "@/lib/mfa-utils";
import { encryptTotpSecret } from "@/lib/totp-secret-store";
import { accountDeny } from "@/lib/account-access";
import { issueMfaChallenge } from "@/lib/mfa-challenge";

export async function POST(req: Request) {
    return accountHandler(async () => {
        const user = await currentMfaUser(true);
        await requireMfaReauthentication(user, await req.json(), true);
        const secret = generateTotpSecret();
        // Check deployment encryption before offering an enrollment QR.
        try { encryptTotpSecret(user.id, secret); } catch { accountDeny(503, "Authenticator encryption unavailable"); }
        await issueMfaChallenge(user.id, user.session_version, "totp-register", secret, 300);
        const authUrl = getTotpAuthUrl(user.email, secret);
        const qrCode = await generateQrCodeDataUrl(authUrl);
        return NextResponse.json({ secret, qrCode, authUrl }, { headers: { "Cache-Control": "no-store" } });
    });
}
