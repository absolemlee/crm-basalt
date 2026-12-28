import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/api-auth-guard";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { isObjectId } from "@/lib/tenant-policy";
import { prismadb } from "@/lib/prisma";

export async function POST(req: Request, props: { params: Promise<{ sequenceId: string }> }) {
    const session = await requireApiAuth();
    if (session instanceof Response) return session;
    const actor = await getCurrentUserTeamId();
    const { sequenceId } = await props.params;
    if (!actor?.teamId || !actor.isAdmin || actor.teamRole === "VIEWER" || !isObjectId(sequenceId)) return new NextResponse("Forbidden", { status: 403 });
    const campaign = await prismadb.crm_Outreach_Campaigns.findFirst({ where: { id: sequenceId, team_id: actor.teamId }, select: { id: true } });
    if (!campaign) return new NextResponse("Not found", { status: 404 });
    const body = await req.json().catch(()=>null);
    if (body?.enabled !== false || body.backfill_only) return NextResponse.json({ error: "Auto-reply activation requires verified inbound event processing" }, { status: 409 });
    const updated = await prismadb.crm_Outreach_Campaigns.updateMany({ where: { id: sequenceId, team_id: actor.teamId }, data: { auto_reply_enabled: false } });
    return updated.count === 1 ? NextResponse.json({ success: true, enabled: false, backfillCount: 0 }) : new NextResponse("Not found", { status: 404 });
}
