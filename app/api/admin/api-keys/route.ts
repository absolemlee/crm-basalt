import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { eligibleKeyIssuer, eligibleKeyPlan, publicApiKeyFields } from "@/lib/api-key-policy";
import { logActivityInternal } from "@/actions/audit";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";

export async function POST(req: Request) {
  try {
    const actor = await getCurrentUserTeamId();
    if (!actor) return new NextResponse("Unauthorized", { status: 401 });
    if (!actor.isAdmin || !actor.teamId) return new NextResponse("Forbidden", { status: 403 });
    const body = await req.json().catch(() => null);
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 100) return new NextResponse("Invalid key name", { status: 400 });

    const [user, team] = await Promise.all([
      prismadb.users.findUnique({ where: { id: actor.userId }, select: { id: true, team_id: true, team_role: true, is_admin: true, is_account_admin: true, userStatus: true, mustChangePassword: true, session_version: true, mfaEnabled: true, mfaSecret: true, authenticators: { select: { id: true } } } }),
      prismadb.team.findUnique({ where: { id: actor.teamId }, select: { id: true, status: true, slug: true, subscription_plan: true, assigned_plan: { select: { slug: true } } } }),
    ]);
    // Keys are bound to an active issuer in the actual tenant, not a temporary
    // impersonation or unrelated platform administrator's home identity.
    if (!eligibleKeyIssuer(user, team, actor.teamId)) return new NextResponse("Forbidden", { status: 403 });
    if (!eligibleKeyPlan(team)) return new NextResponse("API generation requires an active plan.", { status: 402 });

    const raw = `sk_live_${crypto.randomBytes(16).toString("hex")}`;
    const key = await prismadb.crm_ApiKeys.create({
      data: { tenant_id: actor.teamId, name, key_prefix: raw.slice(0, 12), key_hash: await bcrypt.hash(raw, 10), created_by: actor.userId, status: "ACTIVE" },
      select: publicApiKeyFields,
    });
    await logActivityInternal(actor.userId, "API_KEY_CREATED", "api_key", key.id, actor.teamId);
    return NextResponse.json({ ...key, plainTextKey: raw }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("[API_KEY_POST] Creation failed");
    return new NextResponse("Internal Error", { status: 500 });
  }
}
