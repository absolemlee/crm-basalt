import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { systemLogger } from "@/lib/logger";
import { isObjectId, leadScope } from "@/lib/tenant-policy";

export async function GET() {
    try {
        const actor = await getCurrentUserTeamId();
        if (!actor) return new NextResponse("Unauthorized", { status: 401 });
        if (!actor.teamId) return new NextResponse("Tenant required", { status: 403 });

        const data = await prismadb.crm_Leads.findMany({
            where: leadScope({ ...actor, teamId: actor.teamId }),
            include: { assigned_to_user: { select: { name: true } } },
            orderBy: { createdAt: "desc" },
        });
        return NextResponse.json(data);
    } catch (error) {
        systemLogger.error("[LEADS_LIST_GET]", error);
        return new NextResponse("Internal Error", { status: 500 });
    }
}

/** Return requested lead summaries only within the current authorized scope. */
export async function POST(req: Request) {
    try {
        const actor = await getCurrentUserTeamId();
        if (!actor) return new NextResponse("Unauthorized", { status: 401 });
        if (!actor.teamId) return new NextResponse("Tenant required", { status: 403 });
        const body = await req.json().catch(() => null);
        const ids = body?.ids;
        if (!Array.isArray(ids) || ids.length > 100 || !ids.every(isObjectId)) {
            return new NextResponse("Invalid lead IDs", { status: 400 });
        }
        if (!ids.length) return NextResponse.json([]);
        const leads = await prismadb.crm_Leads.findMany({
            where: { ...leadScope({ ...actor, teamId: actor.teamId }), id: { in: ids } },
            select: { id: true, firstName: true, lastName: true, company: true, email: true, jobTitle: true },
        });
        // Never retry an empty scoped result without tenant/ownership constraints.
        return NextResponse.json(leads);
    } catch (error) {
        systemLogger.error("[LEADS_LIST_POST]", error);
        return new NextResponse("Internal Error", { status: 500 });
    }
}
