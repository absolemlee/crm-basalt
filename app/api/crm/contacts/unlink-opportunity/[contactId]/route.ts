import { prismadb } from "@/lib/prisma";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { isObjectId, contactMutationScope, leadScope } from "@/lib/tenant-policy";
import { NextResponse } from "next/server";

export async function PUT(req: Request, props: { params: Promise<{ contactId: string }> }) {
  try {
    const actor = await getCurrentUserTeamId();
    if (!actor) return new NextResponse("Unauthenticated", { status: 401 });
    if (!actor.teamId || actor.teamRole === "VIEWER") return new NextResponse("Forbidden", { status: 403 });
    const { contactId } = await props.params;
    const body = await req.json().catch(() => null);
    if (!isObjectId(contactId) || !isObjectId(body?.opportunityId)) return new NextResponse("Invalid IDs", { status: 400 });
    const scope = { ...actor, teamId: actor.teamId };
    const [contact, opportunity] = await Promise.all([
      prismadb.crm_Contacts.findFirst({ where: { id: contactId, ...contactMutationScope(scope) }, select: { id: true } }),
      prismadb.crm_Opportunities.findFirst({ where: { id: body.opportunityId, ...leadScope(scope) }, select: { id: true } }),
    ]);
    if (!contact || !opportunity) return new NextResponse("Record not found", { status: 404 });
    await prismadb.crm_Contacts.update({
      where: { id: contact.id, ...contactMutationScope(scope) },
      data: { assigned_opportunities: { disconnect: { id: opportunity.id } } },
    });
    return NextResponse.json({ success: true });
  } catch {
    return new NextResponse("Internal Error", { status: 500 });
  }
}
