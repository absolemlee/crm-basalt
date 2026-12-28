import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { isObjectId, leadScope } from "@/lib/tenant-policy";
import { systemLogger } from "@/lib/logger";

export async function POST(req: Request, props: { params: Promise<{ leadId: string }> }) {
  const params = await props.params;
  const actor = await getCurrentUserTeamId();
  if (!actor) return new NextResponse("Unauthorized", { status: 401 });
  if (!actor.teamId || actor.teamRole === "VIEWER") return new NextResponse("Forbidden", { status: 403 });
  if (!isObjectId(params.leadId)) return new NextResponse("Invalid leadId", { status: 400 });

  try {
    const { prompt } = await req.json().catch(() => ({}));
    if (prompt !== null && (typeof prompt !== "string" || prompt.length > 10000)) return new NextResponse("Invalid prompt", { status: 400 });
    const where = { id: params.leadId, ...leadScope({ ...actor, teamId: actor.teamId }) };

    const lead = await prismadb.crm_Leads.findUnique({
      where,
      select: { team_id: true, firstName: true, lastName: true }
    });

    if (!lead) return new NextResponse("Lead not found", { status: 404 });

    await prismadb.crm_Leads.update({
      where,
      data: { voice_prompt_override: prompt || null }
    });
    
    systemLogger.info(`[VOICE_PROMPT] Updated voice instruction override for Lead ${lead.firstName} ${lead.lastName}`);

    return NextResponse.json({ ok: true });
  } catch (error) {
    systemLogger.error("[VOICE_PROMPT_ERROR]", error);
    return new NextResponse("Internal error", { status: 500 });
  }
}
