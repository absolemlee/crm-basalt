import { NextResponse } from "next/server";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { isObjectId, leadScope } from "@/lib/tenant-policy";
import { prismadb } from "@/lib/prisma";
import { systemLogger } from "@/lib/logger";

// POST /api/crm/leads/:leadId/activities/transcript
// Body: { text: string; contactId?: string; role?: string; segmentAt?: string | number; extra?: any }
// Creates an activity entry for a transcript segment during a live call

type Params = { params: Promise<{ leadId: string }> };

export async function POST(req: Request, { params }: Params) {
  try {
    const actor = await getCurrentUserTeamId();
    if (!actor) return new NextResponse("Unauthorized", { status: 401 });
    if (!actor.teamId || actor.teamRole === "VIEWER") return new NextResponse("Forbidden", { status: 403 });

    const { leadId } = await params;
    if (!isObjectId(leadId)) return new NextResponse("Invalid leadId", { status: 400 });

    const payload = await req.json().catch(() => null);
    const text = String(payload?.text || "").trim();
    if (!text || text.length > 20000) return new NextResponse("Missing transcript text", { status: 400 });
    const contactId = payload?.contactId ? String(payload.contactId) : undefined;
    const role = payload?.role ? String(payload.role) : undefined; // e.g., agent|customer|system
    const segmentAt = payload?.segmentAt ? Number(payload.segmentAt) : Date.now();
    const extra = payload?.extra || undefined;

    const lead = await prismadb.crm_Leads.findFirst({
      where: { id: leadId, ...leadScope({ ...actor, teamId: actor.teamId }) }, select: { id: true },
    });
    if (!lead) return new NextResponse("Lead not found", { status: 404 });
    if (contactId) {
      if (!isObjectId(contactId)) return new NextResponse("Invalid contactId", { status: 400 });
      const contact = await prismadb.crm_Contacts.findFirst({
        where: { id: contactId, team_id: actor.teamId }, select: { id: true },
      });
      if (!contact) return new NextResponse("Contact not found", { status: 404 });
    }

    const activity = await prismadb.crm_Lead_Activities.create({
      data: {
        lead: leadId,
        user: actor.userId,
        type: "call_transcript_segment",
        metadata: {
          text,
          contactId,
          role,
          segmentAt,
          extra,
        } as any,
      },
      select: { id: true, type: true, metadata: true, createdAt: true },
    });

    return NextResponse.json({ saved: true, activity }, { status: 200 });
  } catch (error: any) {
    systemLogger.error("[LEAD_TRANSCRIPT_POST]", error?.message || error);
    return new NextResponse("Internal Error", { status: 500 });
  }
}
