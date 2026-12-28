import { NextResponse } from "next/server";
import { accountHandler, requireAccount, accountDeny, updateAccount, accountAudit } from "@/lib/account-access";
export async function POST(req: Request, props: { params: Promise<{ userId: string }> }) {
    return accountHandler(async () => {
        const { actor, target } = await requireAccount((await props.params).userId, "manage");
        if (!actor.platform) accountDeny();
        const user = await updateAccount(target, { is_admin: false, session_version: { increment: 1 } });
        await accountAudit(actor, target, "LEGACY_ADMIN_REVOKED");
        return NextResponse.json(user);
    });
}
