import { NextResponse } from "next/server";
import { accountHandler, requireAccount, accountDeny, updateAccount, accountAudit } from "@/lib/account-access";
import { prismadb } from "@/lib/prisma";
import { comparePassword, hashPassword } from "@/lib/password-utils";
export async function PUT(req: Request, props: { params: Promise<{ userId: string }> }) {
    return accountHandler(async () => {
        const { target, actor } = await requireAccount((await props.params).userId, "self");
        const { password, cpassword, currentPassword } = await req.json();
        if (typeof password !== "string" || password.trim().length < 8 || password.length > 128 || password !== cpassword) accountDeny(400, "Passwords must match and contain 8–128 characters");
        if (target.email === "demo@basalthq.com") accountDeny();
        const current = await prismadb.users.findUnique({ where: { id: target.id }, select: { password: true } });
        if (!current?.password || typeof currentPassword !== "string" || currentPassword.length > 128 || !(await comparePassword(currentPassword.trim(), current.password))) accountDeny(403, "Current password is required");
        await updateAccount(target, { password: await hashPassword(password.trim()), session_version: { increment: 1 }, resetToken: null, resetTokenExpires: null });
        await accountAudit(actor, target, "PASSWORD_CHANGED");
        return NextResponse.json({ success: true });
    });
}
