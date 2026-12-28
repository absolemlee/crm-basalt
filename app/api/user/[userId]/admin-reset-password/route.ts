import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { generateRandomPassword } from "@/lib/utils";
import { hash } from "bcryptjs";
import TempPasswordEmail from "@/emails/TempPasswordEmail";
import { logActivity } from "@/actions/audit";
import { render } from "@react-email/render";
import sendEmail from "@/lib/sendmail";
import { accountHandler, requireAccount, updateAccount, accountAudit } from "@/lib/account-access";
import { hashPassword } from "@/lib/password-utils";
import { systemLogger } from "@/lib/logger";

export async function POST(
    req: Request,
    props: { params: Promise<{ userId: string }> }
) {
    const params = await props.params;
    return accountHandler(async () => {
        const { actor, target: user } = await requireAccount(params.userId, "manage");
        const tempPassword = generateRandomPassword();
        const hashedPassword = await hashPassword(tempPassword);

        await updateAccount(user, {
            session_version: { increment: 1 },
            password: hashedPassword,
            mustChangePassword: true,
            resetToken: null, resetTokenExpires: null,
        });
        let delivered = false;
        // Send Email using Unified Relay
        try {
            const emailHtml = await render(
                TempPasswordEmail({
                    username: user.name || "User",
                    avatar: user.avatar,
                    email: user.email,
                    password: tempPassword,
                    userLanguage: user.userLanguage || "en",
                })
            );

            await sendEmail({
                to: user.email,
                subject: "BasaltCRM - Temporary Password",
                text: `Your temporary password is: ${tempPassword}`,
                html: emailHtml,
                replyTo: "support@basalthq.com"
            });
            delivered = true;
        } catch (emailError) {
            systemLogger.error("[ADMIN_RESET_EMAIL_ERROR]", emailError);
            // Continue execution, we still reset the password in DB
        }

        await accountAudit(actor, user, "ADMIN_PASSWORD_RESET");
        return NextResponse.json({ message: delivered ? "Password reset and email sent." : "Password reset; email delivery failed." });
    });
}
