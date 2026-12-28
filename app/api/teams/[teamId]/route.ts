import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { getSessionAndTeam, unauthorizedResponse } from "@/lib/api-utils";
import { isObjectId } from "@/lib/tenant-policy";
import { systemLogger } from "@/lib/logger";

export async function DELETE(
    req: Request,
    props: { params: Promise<{ teamId: string }> }
) {
    const { error, teamInfo } = await getSessionAndTeam();
    if (error) return error;
    const { teamId } = await props.params;
    if (!isObjectId(teamId)) return new NextResponse("Invalid team ID", { status: 400 });

    const ownsTeam = !teamInfo!.isImpersonating && teamInfo!.teamRole === "OWNER" && teamId === teamInfo!.teamId;
    if (!teamInfo!.isPlatformAdmin && !ownsTeam) {
        return unauthorizedResponse("DELETE_TEAM", `Team:${teamId}`);
    }
    try {
        const team = await prismadb.team.findUnique({ where: { id: teamId }, select: { id: true } });
        if (!team) return new NextResponse("Team not found", { status: 404 });
        // Never perform a partial multi-model purge or erase the audit trail.
        // Tenant offboarding requires a reviewed retention, revocation and disposition workflow.
        return NextResponse.json({ error: "Tenant deletion requires a retention-safe offboarding workflow" }, { status: 409 });
    } catch (error) {
        systemLogger.error("[TEAM_DELETE]", error);
        return new NextResponse("Internal Server Error", { status: 500 });
    }
}
