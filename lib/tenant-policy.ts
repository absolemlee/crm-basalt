/** Server-side policy primitives; no request-controlled tenant IDs are trusted here. */
export type TenantPrincipal = {
  id: string;
  team_id?: string | null;
  team_role?: string | null;
  is_admin?: boolean;
  is_account_admin?: boolean;
};

export const isObjectId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{24}$/i.test(value);

export function normalizedTeamRole(principal: TenantPrincipal): string {
  return (principal.team_role || "").trim().toUpperCase().replace(/ /g, "_");
}

export function isPlatformPrincipal(principal: TenantPrincipal): boolean {
  return normalizedTeamRole(principal) === "PLATFORM_ADMIN";
}

export function isTenantManager(principal: TenantPrincipal): boolean {
  const role = normalizedTeamRole(principal);
  if (role === "VIEWER") return false;
  return isPlatformPrincipal(principal) || ["OWNER", "ADMIN", "SUPER_ADMIN"].includes(role) ||
    !!principal.is_admin || !!principal.is_account_admin;
}

export function canSelectTenant(principal: TenantPrincipal, target: { id: string; parent_id?: string | null; status?: string }): boolean {
  if (!isObjectId(target.id) || target.status !== "ACTIVE") return false;
  if (isPlatformPrincipal(principal)) return true;
  if (target.id === principal.team_id) return true;
  return !!principal.team_id && isTenantManager(principal) && target.parent_id === principal.team_id;
}

export type ScopedActor = { teamId: string; userId: string; isAdmin: boolean; teamRole?: string | null };

export function leadScope(actor: ScopedActor) {
  return { team_id: actor.teamId, ...(actor.isAdmin ? {} : { assigned_to: actor.userId }) };
}

export function contactMutationScope(actor: ScopedActor) {
  return {
    team_id: actor.teamId,
    ...(actor.isAdmin ? {} : {
      OR: [{ createdBy: actor.userId }, { created_by: actor.userId }, { assigned_to: actor.userId }]
    }),
  };
}
