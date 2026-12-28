import { NextResponse } from "next/server";
import { accountHandler, requireAccount, accountDeny, updateAccount, accountAudit } from "@/lib/account-access";
import { mailboxOrigin } from "@/lib/mailbox-connection";
import { canAssignAccountRole } from "@/lib/account-policy";
export async function PATCH(req: Request, props: { params: Promise<{ userId: string }> }) {
    return accountHandler(async () => {
        const origin=req.headers.get("origin");
        if(req.headers.get("sec-fetch-site")==="cross-site"||(origin&&origin!==mailboxOrigin()))accountDeny();
        const { target, actor } = await requireAccount((await props.params).userId, "manage");
        const { team_role } = await req.json();
        if (!canAssignAccountRole(actor, team_role)) accountDeny();
        const user = await updateAccount(target, { team_role, is_admin: false, is_account_admin: false, session_version: { increment: 1 } }, { email: true, team_role: true });
        await accountAudit(actor, target, "ROLE_CHANGE");
        // Preserve the existing security notification after authorized changes.
        try {
            const sendEmail = (await import("@/lib/sendmail")).default;
            await sendEmail({ to: user.email, subject: "Security Alert: Account Role Changed",
                text: "Your account role was changed by an administrator. Contact your administrator if you did not expect this." });
        } catch { console.error("[ROLE_CHANGE_NOTIFICATION] Delivery failed"); }
        return NextResponse.json(user);
    });
}
