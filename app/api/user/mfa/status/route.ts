import { NextResponse } from "next/server";
import { accountHandler } from "@/lib/account-access";
import { recoveryCodeCount, hasRecoveryEnrollmentGrant } from "@/lib/mfa-recovery";
import { currentMfaUser } from "@/lib/mfa-management";
export async function GET() {
    return accountHandler(async () => {
        const user = await currentMfaUser();
        return NextResponse.json({ mfaEnabled: user.mfaEnabled, mfaMethod: user.mfaMethod,
            totpConfigured: !!user.mfaSecret, webauthnConfigured: user.authenticators.length > 0,
            recoveryCodeCount: await recoveryCodeCount(user.id), recoveryEnrollmentAvailable: await hasRecoveryEnrollmentGrant(user) }, { headers: { "Cache-Control": "no-store" } });
    });
}
