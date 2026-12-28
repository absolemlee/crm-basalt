import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { accountActor, accountHandler, accountDeny, updateAccount, accountAudit } from "@/lib/account-access";
import { canManageAccounts, actorRank, accountRank } from "@/lib/account-policy";
import { isObjectId } from "@/lib/tenant-policy";

export async function PUT(req: Request, props: { params: Promise<{ userId: string }> }) {
    return accountHandler(async () => {
        const actor = await accountActor();
        const { userId } = await props.params;
        if (!canManageAccounts(actor) || actor.id === userId) accountDeny();
        const { departmentId, role = "MEMBER", organizationId } = await req.json();
        if (!isObjectId(userId) || !isObjectId(organizationId) || (departmentId !== null && !isObjectId(departmentId)) || !["MEMBER", "VIEWER"].includes(role)) accountDeny(400, "Invalid assignment");
        if (!actor.platform && actor.effectiveTeamId !== organizationId) accountDeny();
        const org = await prismadb.team.findUnique({ where: { id: organizationId }, select: { team_type: true, status: true } });
        if (!org || org.team_type !== "ORGANIZATION" || org.status !== "ACTIVE") accountDeny();
        const target = await prismadb.users.findUnique({ where: { id: userId }, select: {
            id: true, userStatus: true, session_version: true, team_id: true, team_role: true,
            is_admin: true, is_account_admin: true, department_id: true,
            assigned_team: { select: { id: true, team_type: true, parent_id: true, status: true } },
        } });
        if (!target || accountRank(target) >= actorRank(actor)) accountDeny();
        const currentTeam = target.assigned_team;
        if (!currentTeam || currentTeam.status !== "ACTIVE" ||
            (currentTeam.id !== organizationId && (currentTeam.team_type !== "DEPARTMENT" || currentTeam.parent_id !== organizationId))) accountDeny();
        if (departmentId) {
            const dept = await prismadb.team.findUnique({ where: { id: departmentId }, select: { team_type: true, parent_id: true, status: true } });
            if (!dept || dept.status !== "ACTIVE" || dept.team_type !== "DEPARTMENT" || dept.parent_id !== organizationId) accountDeny();
        }
        // Higher-privilege tenant users retain their home organization and role.
        const data = accountRank(target) >= 2 ? { department_id: departmentId } : {
            department_id: departmentId, team_id: departmentId || organizationId, team_role: departmentId ? role : "MEMBER",
        };
        const updated = await updateAccount(target, { ...data, session_version: { increment: 1 } }, { team_id: true, team_role: true, department_id: true });
        await accountAudit(actor, target, "ACCOUNT_DEPARTMENT_CHANGED");
        return NextResponse.json(updated);
    });
}
