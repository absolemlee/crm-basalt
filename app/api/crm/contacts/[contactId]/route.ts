import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { systemLogger } from "@/lib/logger";
import { contactMutationScope, isObjectId } from "@/lib/tenant-policy";

export async function DELETE(req: Request, props: { params: Promise<{ contactId: string }> }) {
  try {
    const actor = await getCurrentUserTeamId();
    if (!actor) return new NextResponse("Unauthenticated", { status: 401 });
    if (!actor.teamId || actor.teamRole === "VIEWER") return new NextResponse("Forbidden", { status: 403 });
    const { contactId } = await props.params;
    if (!isObjectId(contactId)) return new NextResponse("Invalid contact ID", { status: 400 });
    // Atomic tenant + ownership filter: an absent/foreign ID has the same response.
    const result = await prismadb.crm_Contacts.deleteMany({
      where: { id: contactId, ...contactMutationScope({ ...actor, teamId: actor.teamId }) },
    });
    if (result.count !== 1) return new NextResponse("Contact not found", { status: 404 });
    return NextResponse.json({ message: "Contact deleted" });
  } catch (error) {
    systemLogger.error("[CONTACT_DELETE]", error);
    return new NextResponse("Internal Error", { status: 500 });
  }
}
