import { NextResponse } from "next/server";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { isObjectId, leadScope } from "@/lib/tenant-policy";
import { prismadb } from "@/lib/prisma";
import { systemLogger } from "@/lib/logger";

// GET /api/crm/leads/:leadId/notes
// Returns recent notes (lead activities of type "note"). Non-admins only for their assigned leads.
type Params = { params: Promise<{ leadId: string }> };
export async function GET(_req: Request, { params }: Params) {
  try {
    const actor = await getCurrentUserTeamId();
    if (!actor) return new NextResponse("Unauthorized", { status: 401 });
    if (!actor.teamId) return new NextResponse("Forbidden", { status: 403 });

    const { leadId } = await params;
    if (!isObjectId(leadId)) return new NextResponse("Invalid leadId", { status: 400 });

    const lead = await prismadb.crm_Leads.findFirst({
      where: { id: leadId, ...leadScope({ ...actor, teamId: actor.teamId }) }, select: { id: true },
    });
    if (!lead) return new NextResponse("Lead not found", { status: 404 });

    const notes = await prismadb.crm_Lead_Activities.findMany({
      where: { lead: leadId, type: "note", assigned_lead: { is: { team_id: actor.teamId } } },
      orderBy: { createdAt: "desc" as const },
      take: 50,
      select: { id: true, type: true, metadata: true, createdAt: true },
    });

    return NextResponse.json({ notes }, { status: 200 });
  } catch (error) {
    systemLogger.error("[LEAD_NOTES_GET]", error);
    return new NextResponse("Internal Error", { status: 500 });
  }
}

// POST /api/crm/leads/:leadId/notes
// Body: { text: string, mentions?: string[] }
// Creates a lead activity of type "note" with metadata storing text and mentions.
export async function POST(req: Request, { params }: Params) {
  try {
    const actor = await getCurrentUserTeamId();
    if (!actor) return new NextResponse("Unauthorized", { status: 401 });
    if (!actor.teamId) return new NextResponse("Forbidden", { status: 403 });

    const { leadId } = await params;
    if (!isObjectId(leadId)) return new NextResponse("Invalid leadId", { status: 400 });

    const payload = await req.json().catch(() => ({}));
    const rawText = String(payload?.text ?? "");
    const mentions = Array.isArray(payload?.mentions) ? payload.mentions.map((m: any) => String(m)).slice(0, 20) : [];

    if (!rawText.trim()) {
      return new NextResponse("text is required", { status: 400 });
    }

    if (actor.teamRole === "VIEWER") return new NextResponse("Forbidden", { status: 403 });
    const lead = await prismadb.crm_Leads.findFirst({
      where: { id: leadId, ...leadScope({ ...actor, teamId: actor.teamId }) }, select: { id: true },
    });
    if (!lead) return new NextResponse("Lead not found", { status: 404 });

    await prismadb.crm_Lead_Activities.create({
      data: {
        lead: leadId,
        user: actor.userId,
        type: "note",
        metadata: {
          text: rawText.slice(0, 20000),
          mentions,
        } as any,
      },
    });

    import("@/actions/quests/add-raw-xp")
      .then((m) => m.addRawXP({ userId: actor.userId, xpAmount: 1, reason: "Logged CRM Note" }))
      .catch((e) => systemLogger.warn(`[NOTES_GAMIFICATION] Failed to award XP: ${e?.message}`));

    import("@/actions/university/log-user-metric")
      .then((m) => m.logUserMetric("note_created").catch(() => {}));


    return NextResponse.json({ status: "ok" }, { status: 200 });
  } catch (error) {
    systemLogger.error("[LEAD_NOTES_POST]", error);
    return new NextResponse("Internal Error", { status: 500 });
  }
}
