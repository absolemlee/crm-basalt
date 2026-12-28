import { NextResponse } from "next/server";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { executeApprovedAction, rejectAction } from "@/lib/agents/deal-agent";
import { systemLogger } from "@/lib/logger";
import { isObjectId } from "@/lib/tenant-policy";
import { mayDecideDeal } from "@/lib/agents/deal-policy";

export async function POST(req: Request) {
  try {
    const identity = await getCurrentUserTeamId();
    if (!identity) return new NextResponse("Unauthorized", { status: 401 });
    if (!identity.teamId) return new NextResponse("Forbidden", { status: 403 });
    const actor = { ...identity, teamId: identity.teamId };
    if (!mayDecideDeal(actor)) return new NextResponse("Forbidden", { status: 403 });

    const body = await req.json().catch(() => null);
    if (!isObjectId(body?.actionId) || !["approve", "reject"].includes(body.decision) ||
      Object.hasOwn(body, "modifiedPayload") ||
      (body.reason !== undefined && (typeof body.reason !== "string" || body.reason.length > 1000))) {
      return new NextResponse("Invalid approval request; proposal edits require a separate review", { status: 400 });
    }

    const result = body.decision === "approve"
      ? await executeApprovedAction(body.actionId, actor)
      : await rejectAction(body.actionId, actor, body.reason);
    return NextResponse.json(result, { status: result.httpStatus });
  } catch (error) {
    systemLogger.error("[DEAL_AGENT_APPROVE]", error);
    return new NextResponse("Internal Error", { status: 500 });
  }
}
