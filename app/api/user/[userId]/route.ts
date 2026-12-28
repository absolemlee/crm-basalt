import { NextResponse } from "next/server";
import { accountHandler, requireAccount, publicAccountSelect, accountDeny, unchangedAccount } from "@/lib/account-access";
import { prismadb } from "@/lib/prisma";

export async function GET(req: Request, props: { params: Promise<{ userId: string }> }) {
    return accountHandler(async () => {
        const { userId } = await props.params;
        const { target } = await requireAccount(userId, "read");
        const user = await prismadb.users.findUnique({ where: unchangedAccount(target), select: publicAccountSelect });
        return NextResponse.json(user ? [user] : [], { headers: { "Cache-Control": "no-store" } });
    });
}
export async function DELETE(req: Request, props: { params: Promise<{ userId: string }> }) {
    return accountHandler(async () => {
        const { userId } = await props.params;
        await requireAccount(userId, "read");
        // Purging this model cascades audit records. Do not expose irreversible
        // removal until a retention-safe, reauthenticated deletion flow exists.
        return accountDeny(409, "Account purge requires a dedicated retention-safe deletion workflow. Use account deactivation.");
    });
}
