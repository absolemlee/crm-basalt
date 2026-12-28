import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { accountActor, accountDeny, accountHandler, requireAccount, publicAccountSelect, updateAccount, accountAudit } from "@/lib/account-access";
import { canonicalEmail } from "@/lib/session-policy";
import { hashPassword } from "@/lib/password-utils";

async function platformActor() {
    const actor = await accountActor();
    if (!actor.platform) accountDeny();
    return actor;
}
export async function GET() {
    return accountHandler(async () => {
        await platformActor();
        const users = await prismadb.users.findMany({ where: { is_admin: true }, select: publicAccountSelect });
        return NextResponse.json(users, { headers: { "Cache-Control": "no-store" } });
    });
}
export async function POST(req: Request) {
    return accountHandler(async () => {
        const actor = await platformActor();
        const { name, email, password } = await req.json();
        const normalized = canonicalEmail(email);
        if (!normalized || typeof password !== "string" || password.trim().length < 8 || password.length > 128 || typeof name !== "string" || name.length > 200) accountDeny(400, "Invalid account details");
        const existing = await prismadb.users.findUnique({ where: { email: normalized }, select: { id: true } });
        if (existing) {
            const { target } = await requireAccount(existing.id, "manage");
            const updated = await updateAccount(target, { is_admin: true, session_version: { increment: 1 } });
            await accountAudit(actor, target, "LEGACY_ADMIN_GRANTED");
            return NextResponse.json(updated);
        }
        const user = await prismadb.users.create({ data: { name, email: normalized, password: await hashPassword(password.trim()), is_admin: true, userStatus: "ACTIVE", mustChangePassword: true }, select: publicAccountSelect });
        await accountAudit(actor, user, "LEGACY_ADMIN_CREATED");
        return NextResponse.json(user);
    });
}
export async function DELETE(req: Request) {
    return accountHandler(async () => {
        const actor = await platformActor();
        const id = new URL(req.url).searchParams.get("id");
        if (!id) accountDeny(400, "ID required");
        const { target } = await requireAccount(id, "manage");
        await updateAccount(target, { is_admin: false, session_version: { increment: 1 } });
        await accountAudit(actor, target, "LEGACY_ADMIN_REVOKED");
        return NextResponse.json({ success: true });
    });
}
