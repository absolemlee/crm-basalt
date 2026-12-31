import { NextResponse } from "next/server";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { isObjectId } from "@/lib/tenant-policy";
import { prismadb } from "@/lib/prisma";
import { readCaseInteractionTimeline } from "@/lib/interactions/case-timeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const reply = (status: number, body: Record<string, unknown>) => NextResponse.json(body, {
  status, headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" }
});

export async function GET(req: Request, { params }: { params: Promise<{ caseId: string }> }) {
  try {
    const actor = await getCurrentUserTeamId();
    if (!actor) return reply(401, { error: "Unauthorized" });
    if (!actor.teamId || actor.isImpersonating || actor.teamRole === "VIEWER") return reply(403, { error: "Denied" });
    const { caseId } = await params;
    if (!isObjectId(caseId)) return reply(404, { error: "Conversation unavailable" });
    const q = new URL(req.url).searchParams;
    if (Array.from(q.keys()).some(k => k !== "limit" && k !== "cursor") ||
        q.getAll("limit").length > 1 || q.getAll("cursor").length > 1) return reply(400, { error: "Invalid pagination" });
    const rawLimit = q.get("limit") ?? "20";
    if (!/^[1-9][0-9]?$/.test(rawLimit) || Number(rawLimit) > 50) return reply(400, { error: "Invalid pagination" });
    const cursor = q.get("cursor") ?? undefined;
    if (cursor !== undefined && !/^[A-Za-z0-9_-]{40,512}$/.test(cursor)) return reply(400, { error: "Invalid pagination" });
    const context = { userId: actor.userId, teamId: actor.teamId };
    const data = await prismadb.$transaction(async (tx: any) => {
      const outcome = await readCaseInteractionTimeline(tx, context, caseId, { limit: Number(rawLimit), cursor });
      // No input, source IDs, body, cursor, PII or case identifier logged.
      await tx.systemActivity.create({ data: {
        userId: context.userId, team_id: context.teamId, action: outcome.status === 200 ? "UOC_CONVERSATION_READ" : "UOC_CONVERSATION_DENIED",
        resource: "UocInteraction"
      } });
      return outcome;
    });
    return reply(data.status, data.body);
  } catch { return reply(503, { error: "Conversation unavailable" }); }
}
