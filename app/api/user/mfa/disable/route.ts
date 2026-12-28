import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { accountHandler, accountDeny } from "@/lib/account-access";
import { currentMfaUser, requireMfaReauthentication } from "@/lib/mfa-management";
import { requiresPrivilegedMfa } from "@/lib/privileged-mfa-policy";
import { clearRecoveryState } from "@/lib/mfa-recovery";
import { logActivityInternal } from "@/actions/audit";

export async function POST(req: Request) {
    return accountHandler(async () => {
        const user = await currentMfaUser();
        const body = await req.json();
        if (!["totp", "webauthn", "all"].includes(body?.method)) accountDeny(400, "Select a factor");
        const removeTotp = body.method !== "webauthn";
        const removePasskeys = body.method !== "totp";
        const remainingTotp = !removeTotp && !!user.mfaSecret;
        const remainingPasskeys = !removePasskeys && user.authenticators.length > 0;
        if (requiresPrivilegedMfa(user) && !remainingTotp && !remainingPasskeys) accountDeny(403, "Privileged accounts must retain a configured MFA factor");
        await requireMfaReauthentication(user, body);
        await prismadb.$transaction(async (tx: any) => {
            const changed = await tx.users.updateMany({ where: { id: user.id, session_version: user.session_version, userStatus: "ACTIVE" }, data: {
                mfaEnabled: remainingTotp || remainingPasskeys,
                mfaMethod: remainingTotp ? "TOTP" : remainingPasskeys ? "WEBAUTHN" : "NONE",
                ...(removeTotp ? { mfaSecret: null, mfaTotpLastStep: null } : {}),
                mfaBackupCodes: null,
                session_version: { increment: 1 },
            } });
            if (changed.count !== 1) accountDeny(409, "Account changed; retry");
            if (removePasskeys) await tx.authenticator.deleteMany({ where: { userId: user.id } });
            await clearRecoveryState(tx, user.id);
        });
        await logActivityInternal(user.id, "MFA_FACTORS_CHANGED", "Security", "Removed factor: " + body.method, user.team_id || undefined);
        if (!remainingTotp && !remainingPasskeys) {
            try {
                const sendEmail = (await import("@/lib/sendmail")).default;
                await sendEmail({ to: user.email, subject: "Security Alert: Multi-Factor Authentication Disabled",
                    text: "MFA was disabled on your account. If you did not perform this action, contact your administrator and reset your password." });
            } catch { console.error("[MFA_CHANGE_NOTIFICATION] Delivery failed"); }
        }
        return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
    });
}
