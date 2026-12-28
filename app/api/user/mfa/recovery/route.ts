import { NextResponse } from "next/server";
import { accountHandler, accountDeny } from "@/lib/account-access";
import { currentMfaUser, requireMfaReauthentication } from "@/lib/mfa-management";
import { rotateRecoveryCodes, recoveryCodeCount } from "@/lib/mfa-recovery";
import { logActivityInternal } from "@/actions/audit";

const json = (body: unknown) => NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
export async function GET() {
    return accountHandler(async () => {
        const user = await currentMfaUser();
        return json({ remaining: await recoveryCodeCount(user.id) });
    });
}
export async function POST(req: Request) {
    return accountHandler(async () => {
        if (req.headers.get("origin") !== new URL(process.env.NEXTAUTH_URL || "http://invalid.invalid").origin) accountDeny(403, "Invalid origin");
        const user = await currentMfaUser();
        const input = await req.json();
        if (!["generate", "revoke"].includes(input.action)) accountDeny(400, "Invalid action");
        if (!user.mfaEnabled || (!user.mfaSecret && !user.authenticators.length)) accountDeny(403, "Enroll an MFA factor first");
        // Recovery grants cannot issue or replace recovery codes.
        await requireMfaReauthentication(user, input);
        const codes = await rotateRecoveryCodes(user, input.action === "revoke");
        if (!codes) accountDeny(409, "Account changed; try again");
        await logActivityInternal(user.id, input.action === "revoke" ? "MFA_RECOVERY_REVOKED" : "MFA_RECOVERY_GENERATED", "Security", "Recovery code set changed", user.team_id);
        return json({ codes, signInAgain: true });
    });
}
