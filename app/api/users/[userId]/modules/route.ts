import { NextResponse } from "next/server";
import { accountHandler, requireAccount, updateAccount, validateAccountModules, accountAudit } from "@/lib/account-access";
export async function GET(req: Request, props: { params: Promise<{ userId: string }> }) {
    return accountHandler(async () => {
        const { target } = await requireAccount((await props.params).userId, "read");
        return NextResponse.json({ modules: target.assigned_modules || [], name: target.name });
    });
}
export async function PUT(req: Request, props: { params: Promise<{ userId: string }> }) {
    return accountHandler(async () => {
        const { actor, target } = await requireAccount((await props.params).userId, "manage");
        const modules = await validateAccountModules((await req.json()).modules, target.team_id);
        const result = await updateAccount(target, { assigned_modules: modules, session_version: { increment: 1 } }, { assigned_modules: true });
        await accountAudit(actor, target, "ACCOUNT_MODULES_CHANGED");
        return NextResponse.json({ modules: result.assigned_modules });
    });
}
