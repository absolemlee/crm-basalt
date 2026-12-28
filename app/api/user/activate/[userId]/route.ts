import { NextResponse } from "next/server";
import { accountHandler, requireAccount, updateAccount, accountAudit } from "@/lib/account-access";
export async function POST(req: Request, props: { params: Promise<{ userId: string }> }) {
    return accountHandler(async () => {
        const { actor, target } = await requireAccount((await props.params).userId, "manage");
        const user = await updateAccount(target, { userStatus: "ACTIVE", session_version: { increment: 1 } });
        await accountAudit(actor, target, "ACCOUNT_ACTIVE");
        try {
            const sendEmail = (await import("@/lib/sendmail")).default;
            await sendEmail({ to: user.email, subject: "Account activated", text: "Your account was activated. You may now sign in." });
        } catch { console.error("[ACCOUNT_ACTIVATION_NOTIFICATION] Delivery failed"); }
        return NextResponse.json(user);
    });
}
