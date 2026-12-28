import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prismadb } from "@/lib/prisma";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { isObjectId, normalizedTeamRole } from "@/lib/tenant-policy";
import { AccountActor, canReadAccount, canManageAccount, canManageAccounts } from "@/lib/account-policy";
import { logActivityInternal } from "@/actions/audit";
import { CRM_MODULES, type CrmModule } from "@/lib/role-permissions";

export const publicAccountSelect = {
    id: true, name: true, email: true, username: true, avatar: true, account_name: true,
    userLanguage: true, userStatus: true, team_id: true, team_role: true,
    department_id: true, is_admin: true, is_account_admin: true, created_on: true, lastKnownRegion: true,
} as const;
const targetSelect = { ...publicAccountSelect, session_version: true, assigned_modules: true } as const;
export class AccountAccessError extends Error {
    constructor(public status: number, message: string) { super(message); }
}
export function accountDeny(status = 403, message = "Forbidden"): never { throw new AccountAccessError(status, message); }
export async function accountHandler(action: () => Promise<Response>) {
    try { return await action(); }
    catch (error) {
        if (error instanceof AccountAccessError) return NextResponse.json({ error: error.message }, { status: error.status });
        console.error("[ACCOUNT_ACCESS]", error instanceof Error ? error.name : "Error");
        return NextResponse.json({ error: "Account operation failed" }, { status: 500 });
    }
}
export async function accountActor(): Promise<AccountActor> {
    const session = await getServerSession(authOptions);
    if (!isObjectId(session?.user?.id)) accountDeny(401, "Unauthorized");
    const user = await prismadb.users.findUnique({ where: { id: session!.user.id }, select: {
        id: true, team_id: true, team_role: true, is_admin: true, is_account_admin: true,
        userStatus: true, mustChangePassword: true, session_version: true,
    } });
    if (!user || user.userStatus !== "ACTIVE" || user.mustChangePassword ||
        user.session_version !== session!.user.session_version) accountDeny(401, "Unauthorized");
    const context = await getCurrentUserTeamId();
    if (!context) accountDeny(401, "Unauthorized");
    return { ...user, effectiveTeamId: context.teamId, platform: context.isPlatformAdmin && context.isGlobalAdmin && !context.isImpersonating,
        effectiveRole: context.isImpersonating && normalizedTeamRole(user) === "PLATFORM_ADMIN" ? "OWNER" : normalizedTeamRole(user) };
}
export async function requireAccount(id: string, mode: "self" | "read" | "manage") {
    const actor = await accountActor();
    if (!isObjectId(id)) accountDeny(400, "Invalid user ID");
    if (mode === "self" && actor.id !== id) accountDeny();
    if (mode === "manage" && !canManageAccounts(actor)) accountDeny();
    const target = await prismadb.users.findUnique({ where: { id }, select: targetSelect });
    if (!target) accountDeny(404, "User not found");
    if (mode === "read" && !canReadAccount(actor, target) || mode === "manage" && !canManageAccount(actor, target)) accountDeny();
    return { actor, target };
}
export function unchangedAccount(target: any) {
    // Include authorization-relevant state in the actual update predicate.
    return { id: target.id, session_version: target.session_version, userStatus: target.userStatus,
        ...(target.team_id != null ? { team_id: target.team_id } : { OR: [{ team_id: null }, { team_id: { isSet: false } }] }),
        ...(target.team_role != null ? { team_role: target.team_role } : { AND: [{ OR: [{ team_role: null }, { team_role: { isSet: false } }] }] }),
        is_admin: target.is_admin, is_account_admin: target.is_account_admin };
}
export async function updateAccount(target: any, data: any, select: any = publicAccountSelect) {
    try { return await prismadb.users.update({ where: unchangedAccount(target), data, select }); }
    catch (error: any) { if (error?.code === "P2025") accountDeny(409, "Account changed; retry"); throw error; }
}
export async function accountAudit(actor: AccountActor, target: any, action: string) {
    await logActivityInternal(actor.id, action, "User Management", "Target user: " + target.id, target.team_id || actor.effectiveTeamId || undefined);
}
const moduleIds = (list: CrmModule[]): string[] => list.flatMap(m => [m.id, ...moduleIds(m.children || [])]);
const knownModules = new Set(moduleIds(CRM_MODULES));
export async function validateAccountModules(modules: unknown, teamId?: string | null): Promise<string[]> {
    if (!Array.isArray(modules) || modules.length > 200 || !modules.every(m => typeof m === "string" && knownModules.has(m))) accountDeny(400, "Invalid modules");
    if (teamId) {
        const team = await prismadb.team.findUnique({ where: { id: teamId }, select: { status: true, allowed_modules: true } });
        if (!team || team.status !== "ACTIVE") accountDeny();
        if (team.allowed_modules?.length && modules.some(m => !team.allowed_modules.some((allowed: string) => m === allowed || m.startsWith(allowed + ".")))) accountDeny(403, "Module outside team allowance");
    }
    return Array.from(new Set(modules)) as string[];
}
