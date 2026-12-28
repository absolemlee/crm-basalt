import { NextResponse } from "next/server";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { isObjectId, leadScope } from "@/lib/tenant-policy";
import { prismadb } from "@/lib/prisma";
import { systemLogger } from "@/lib/logger";

/**
 * POST /api/outreach/reset/[leadId]
 * Resets a single lead's outreach state back to IDLE and pipeline stage to Identify.
 * Does NOT delete notes or activities; inserts a reset activity for traceability.
 */
export async function POST(_: Request, props: { params: Promise<{ leadId: string }> }) {
  const params = await props.params;
  try {
    const actor = await getCurrentUserTeamId();
    if (!actor) {
      return new NextResponse("Unauthorized", { status: 401 });
    }

    if (!actor.teamId || actor.teamRole === "VIEWER") return new NextResponse("Forbidden", { status: 403 });
    const leadId = params.leadId;
    if (!isObjectId(leadId)) return new NextResponse("Invalid leadId", { status: 400 });

    // Ensure lead exists and (if not admin) is assigned to the user
    const lead = await prismadb.crm_Leads.findUnique({
      where: { id: leadId, ...leadScope({ ...actor, teamId: actor.teamId }) },
      select: { id: true },
    });
    if (!lead) return new NextResponse("Lead not found", { status: 404 });

    await prismadb.crm_Leads.update({
      where: { id: leadId, ...leadScope({ ...actor, teamId: actor.teamId }) },
      data: {
        outreach_status: "IDLE" as any,
        outreach_sent_at: null as any,
        outreach_first_message_id: null as any,
        outreach_open_token: null as any,
        pipeline_stage: "Identify" as any,
      },
    });

    await prismadb.crm_Lead_Activities.create({
      data: {
        lead: leadId,
        user: actor.userId,
        type: "email_reset",
        metadata: { reason: "Manual reset by user" } as any,
      },
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
     
    systemLogger.error("[OUTREACH_RESET_POST]", error);
    return new NextResponse("Internal Error", { status: 500 });
  }
}
