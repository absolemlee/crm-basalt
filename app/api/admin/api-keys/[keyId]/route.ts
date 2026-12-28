import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { isObjectId } from "@/lib/tenant-policy";
import { publicApiKeyFields } from "@/lib/api-key-policy";
import { logActivityInternal } from "@/actions/audit";

export async function DELETE(req: Request, { params }: { params: Promise<{ keyId: string }> }) {
  try {
    const actor = await getCurrentUserTeamId();
    if (!actor) return new NextResponse("Unauthorized", { status: 401 });
    if (!actor.isAdmin || !actor.teamId) return new NextResponse("Forbidden", { status: 403 });
    const { keyId } = await params;
    if (!isObjectId(keyId)) return new NextResponse("Invalid key ID", { status: 400 });
    const revoked = await prismadb.crm_ApiKeys.updateMany({
      where: { id: keyId, tenant_id: actor.teamId, status: "ACTIVE" }, data: { status: "REVOKED" },
    });
    if (revoked.count !== 1) return new NextResponse("Key not found or inactive", { status: 404 });
    const key = await prismadb.crm_ApiKeys.findFirst({ where: { id: keyId, tenant_id: actor.teamId }, select: publicApiKeyFields });
    await logActivityInternal(actor.userId, "API_KEY_REVOKED", "api_key", keyId, actor.teamId);
    return NextResponse.json(key);
  } catch {
    console.error("[API_KEY_DELETE] Revocation failed");
    return new NextResponse("Internal Error", { status: 500 });
  }
}
