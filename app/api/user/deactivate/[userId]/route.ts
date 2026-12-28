import { NextResponse } from "next/server";
import { accountHandler, requireAccount, updateAccount, accountAudit } from "@/lib/account-access";
export async function POST(req: Request, props: { params: Promise<{ userId: string }> }) {
    return accountHandler(async () => {
        const { actor, target } = await requireAccount((await props.params).userId, "manage");
        const user = await updateAccount(target, { userStatus: "INACTIVE", session_version: { increment: 1 } });
        await accountAudit(actor, target, "ACCOUNT_INACTIVE");
        return NextResponse.json(user);
    });
}
