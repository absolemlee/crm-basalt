import { getServerSession } from "next-auth";
import { authOptions, bootstrapAuthOptions } from "@/lib/auth";
import { prismadb } from "@/lib/prisma";
import { comparePassword } from "@/lib/password-utils";
import { accountDeny } from "@/lib/account-access";
import { allowMfaAttempt, consumeTotpCode } from "@/lib/mfa-totp";
import { consumeMfaChallenge } from "@/lib/mfa-challenge";
import { consumeRecoveryEnrollmentGrant } from "./mfa-recovery";
import { isObjectId } from "@/lib/tenant-policy";

export async function currentMfaUser(allowBootstrap = false) {
    const session = await getServerSession(allowBootstrap ? bootstrapAuthOptions : authOptions);
    if (!isObjectId(session?.user?.id) || session?.user.mustChangePassword) accountDeny(401, "Unauthorized");
    const user = await prismadb.users.findUnique({ where: { id: session!.user.id },
        include: { authenticators: true } });
    if (!user || user.userStatus !== "ACTIVE" || user.mustChangePassword || user.session_version !== session!.user.session_version) accountDeny(401, "Unauthorized");
    return user;
}

/** A live session by itself cannot add or remove factors. Prove password and
 * one existing factor (when configured), with a one-time credential receipt. */
export async function requireMfaReauthentication(user: any, input: any, allowRecoveryEnrollment = false) {
    const password = input?.currentPassword;
    if (!await allowMfaAttempt(user.id, "management")) accountDeny(429, "Too many verification attempts; try again shortly");
    if (typeof password !== "string" || password.length > 128 || !user.password ||
        !await comparePassword(password.trim(), user.password)) accountDeny(403, "Current password required");
    if (allowRecoveryEnrollment && input?.useRecoveryGrant === true) {
        if (!await consumeRecoveryEnrollmentGrant(user)) accountDeny(403, "Recovery enrollment authorization expired or already used");
        return;
    }
    // Stale factor configurations are not treated as unprotected.
    if (user.mfaEnabled || user.mfaSecret || user.authenticators.length) {
        const code = input?.existingCode;
        const receipt = input?.mfaToken;
        const ok = typeof code === "string" && user.mfaSecret
            ? await consumeTotpCode(user, code)
            : user.authenticators.length > 0 && await consumeMfaChallenge(user.id, user.session_version, "webauthn-receipt", receipt);
        if (!ok) accountDeny(403, "Verify an existing MFA factor");
    }
}
