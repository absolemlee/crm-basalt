import { normalizedTeamRole } from "@/lib/tenant-policy";

export const ACCOUNT_ROLE_RANK: Record<string, number> = {
    VIEWER: 0, MEMBER: 1, ADMIN: 2, SUPER_ADMIN: 3, OWNER: 4, PLATFORM_ADMIN: 5,
};
export type AccountPrincipal = { id: string; team_id?: string | null; team_role?: string | null; is_admin?: boolean; is_account_admin?: boolean };
export type AccountActor = AccountPrincipal & { effectiveTeamId: string | null; platform: boolean; effectiveRole: string; session_version: number };
export function accountRank(principal: AccountPrincipal) {
    const rank = ACCOUNT_ROLE_RANK[normalizedTeamRole(principal)] ?? 5; // unknown roles denied as targets
    return Math.max(rank, principal.is_admin || principal.is_account_admin ? 2 : 0);
}
export function actorRank(actor: AccountActor) {
    return actor.platform ? 5 : Math.min(ACCOUNT_ROLE_RANK[actor.effectiveRole] ?? -1, 4);
}
export function canManageAccounts(actor: AccountActor) {
    return actor.platform || (!!actor.effectiveTeamId && actorRank(actor) >= 2);
}
export function canManageAccount(actor: AccountActor, target: AccountPrincipal) {
    if (actor.id === target.id || !canManageAccounts(actor) || accountRank(target) >= actorRank(actor)) return false;
    return actor.platform || (!!actor.effectiveTeamId && actor.effectiveTeamId === target.team_id);
}
export function canReadAccount(actor: AccountActor, target: AccountPrincipal) {
    return actor.id === target.id || canManageAccount(actor, target);
}
export function canAssignAccountRole(actor: AccountActor, role: unknown): role is string {
    return typeof role === "string" && Object.hasOwn(ACCOUNT_ROLE_RANK, role) &&
        role !== "PLATFORM_ADMIN" && canManageAccounts(actor) && ACCOUNT_ROLE_RANK[role] < actorRank(actor);
}
