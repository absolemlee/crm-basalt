import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { generateRandomPassword } from "@/lib/utils";
import { logActivity } from "@/actions/audit";
import { getCurrentUserTeamId } from "@/lib/team-utils";

import { hash } from "bcryptjs";
import { hashPassword } from "@/lib/password-utils";

import InviteUserEmail from "@/emails/InviteUser";
import sendEmail from "@/lib/sendmail";
import { render } from "@react-email/render";
import { accountActor, accountHandler, accountDeny, publicAccountSelect, validateAccountModules } from "@/lib/account-access";
import { canManageAccounts, canAssignAccountRole } from "@/lib/account-policy";
import { canonicalEmail } from "@/lib/session-policy";
import { systemLogger } from "@/lib/logger";
import { verifyEmailIdentity } from "@/lib/aws/ses-verify";

export async function POST(req: Request) {
  return accountHandler(async () => {
  const actor = await accountActor();
  if (!canManageAccounts(actor) || !actor.effectiveTeamId) accountDeny();
  const teamInfo = { teamId: actor.effectiveTeamId, userId: actor.id };
  try {
    const body = await req.json();
    const { name, language, role = "MEMBER" } = body;
    const email = canonicalEmail(body.email);
    if (!canAssignAccountRole(actor, role)) accountDeny();
    const assigned_modules = await validateAccountModules(body.assigned_modules ?? [], teamInfo.teamId);

    if (typeof name !== "string" || !name || name.length > 200 || !email || language !== "en") {
      return NextResponse.json(
        { error: "Name, Email, and Language is required!" },
        {
          status: 400,
        }
      );
    }

    const password = generateRandomPassword();

    const appUrl = process.env.NEXT_PUBLIC_APP_URL;
    console.log("InviteUser Route - appUrl:", appUrl);

    const message = `You have been invited to ${process.env.NEXT_PUBLIC_APP_NAME} \n\n Your username is: ${email} \n\n Your password is: ${password} \n\n Please login to ${appUrl} \n\n Thank you \n\n ${process.env.NEXT_PUBLIC_APP_NAME}`;

    //Check if user already exists in local database
    const checkexisting = await prismadb.users.findUnique({ where: { email }, select: { id: true } });

    if (checkexisting) {
      // Existing identities cannot be moved or promoted by an invitation.
      return NextResponse.json({ error: "Existing account requires a separate authorized transfer process" }, { status: 409 });
    } else {
  // SOC2 CC6.1 / A1.2: Check resource quotas before allowing invitation
  if (teamInfo?.teamId) {
    const { checkTeamQuota } = await import("@/lib/quota-service");
    const quota = await checkTeamQuota(teamInfo.teamId, "USERS", teamInfo.userId);
    if (!quota.allowed) {
      return NextResponse.json({ error: quota.message }, { status: 403 });
    }
  }

      // New user creation
      let user;
      try {
        user = await prismadb.users.create({
          data: {
            name,
            username: "",
            avatar: "",
            account_name: "",
            is_account_admin: false,
            is_admin: false,
            email,
            userStatus: "ACTIVE",
            userLanguage: "en",
            password: await hashPassword(password),
            assigned_modules: assigned_modules || [],
            team_id: teamInfo.teamId, // Assign to the current team
            team_role: role, // Validated below caller privilege
            mustChangePassword: true,
          },
          select: publicAccountSelect,
        });
      } catch (createErr: any) {
        systemLogger.error("[INVITE_USER] Failed to create user:", createErr?.message || createErr);
        return NextResponse.json(
          { error: "Failed to create user" },
          { status: 500 }
        );
      }

      if (!user) {
        return new NextResponse("User not created", { status: 500 });
      }

      // Send invitation email (non-blocking — user is already created)
      try {
        const emailHtml = await render(
          InviteUserEmail({
            invitedByUsername: "Administrator",
            username: user?.name!,
            invitedUserPassword: password,
            userLanguage: "en",
            appUrl: appUrl || "",
          })
        );

        await sendEmail({
          from: process.env.EMAIL_FROM,
          to: user.email,
          subject: `You have been invited to ${process.env.NEXT_PUBLIC_APP_NAME}`,
          text: message,
          html: emailHtml,
        });

        console.log("Invitation email sent successfully via Unified Relay");
      } catch (emailErr: any) {
        // Log but don't fail — user was already created successfully
        systemLogger.error(`[INVITE_USER] User ${email} created but invitation email failed:`, emailErr?.message || emailErr);
      }

      // Auto-trigger SES email verification for the new user's email
      try {
          await verifyEmailIdentity(user.email);
          console.log(`[SES_VERIFY] Auto-triggered verification for invited user: ${user.email}`);
      } catch (sesError) {
          // Non-blocking — verification can be re-triggered from the post-login modal
          systemLogger.error(`[SES_VERIFY] Failed to auto-trigger for ${user.email}:`, sesError);
      }

      await logActivity(
        "Invited User",
        "User Management",
        `Invited user ${email} to team ${teamInfo.teamId}`
      );

      return NextResponse.json(user, { status: 200 });
    }
  } catch (error) {
    if (error instanceof (await import("@/lib/account-access")).AccountAccessError) throw error;
    systemLogger.error("[USERACTIVATE_POST]", error);
    return new NextResponse("Initial error", { status: 500 });
  }
  });
}
