import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { accountHandler, accountDeny } from "@/lib/account-access";
import { currentMfaUser } from "@/lib/mfa-management";
import { consumeMfaChallenge } from "@/lib/mfa-challenge";
import { encryptTotpSecret } from "@/lib/totp-secret-store";
import { verifyTotpTimeStep } from "@/lib/mfa-utils";
import { allowMfaAttempt } from "@/lib/mfa-totp";
import type { Prisma } from "@prisma/client";
import { clearRecoveryState } from "@/lib/mfa-recovery";
import { logActivityInternal } from "@/actions/audit";

export async function POST(req: Request) {
    return accountHandler(async () => {
        const user = await currentMfaUser(true);
        const { code, secret } = await req.json();
        if (!await allowMfaAttempt(user.id, "totp")) accountDeny(429, "Too many verification attempts; try again shortly");
        if (typeof secret !== "string" || !/^[A-Z2-7]{32}$/.test(secret)) accountDeny(400, "Invalid enrollment");
        const step = await verifyTotpTimeStep(code, secret);
        if (step === null || !await consumeMfaChallenge(user.id, user.session_version, "totp-register", secret)) accountDeny(400, "Invalid enrollment code or expired setup");
        let encrypted: string;
        try { encrypted = encryptTotpSecret(user.id, secret); } catch { accountDeny(503, "Authenticator encryption unavailable"); }
        await prismadb.$transaction(async (tx: Prisma.TransactionClient) => {
            const updated = await tx.users.updateMany({
                where: { id: user.id, session_version: user.session_version, userStatus: "ACTIVE" },
                data: { mfaEnabled: true, mfaMethod: "TOTP", mfaSecret: encrypted!, mfaTotpLastStep: step, mfaBackupCodes: null, session_version: { increment: 1 } },
            });
            if (updated.count !== 1) accountDeny(409, "Account changed; retry");
            await clearRecoveryState(tx, user.id);
        });
        await logActivityInternal(user.id, "MFA_TOTP_ENROLLED", "Security", "Authenticator app enrolled", user.team_id || undefined);
        return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
    });
}
