import { prismadb } from "@/lib/prisma";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { isObjectId } from "@/lib/tenant-policy";
import { NextResponse } from "next/server";

export async function POST(req: Request, props: { params: Promise<{ accountId: string }> }) {
  try {
    const actor = await getCurrentUserTeamId();
    if (!actor) return new NextResponse("Unauthenticated", { status: 401 });
    if (!actor.teamId || actor.teamRole === "VIEWER") return new NextResponse("Forbidden", { status: 403 });
    const { accountId } = await props.params;
    if (!isObjectId(accountId)) return new NextResponse("Invalid account ID", { status: 400 });
    const where = { id: accountId, team_id: actor.teamId, ...(actor.isAdmin ? {} : { assigned_to: actor.userId }) };
    const account = await prismadb.crm_Accounts.findFirst({ where, select: { id: true } });
    if (!account) return new NextResponse("Account not found", { status: 404 });
    await prismadb.crm_Accounts.update({
      where,
      data: { watching_users: { disconnect: { id: actor.userId } } },
    });
    return NextResponse.json({ success: true });
  } catch {
    return new NextResponse("Internal Error", { status: 500 });
  }
}
