import { hasEnrolledMfa } from "./privileged-mfa-policy";
import { isObjectId, isTenantManager } from "@/lib/tenant-policy";

export const API_KEY_PATTERN = /^sk_live_[a-f0-9]{32}$/;
export function extractApiKey(header: string | null): string | null {
  if (!header?.startsWith("Bearer ")) return null;
  const value = header.slice(7);
  return API_KEY_PATTERN.test(value) ? value : null;
}
export function eligibleKeyIssuer(user: any, team: any, tenantId: unknown): boolean {
  return isObjectId(tenantId) && team?.id === tenantId && team.status === "ACTIVE" &&
    user?.team_id === tenantId && user?.userStatus === "ACTIVE" && !user.mustChangePassword &&
    isObjectId(user.id) && isTenantManager(user) && hasEnrolledMfa(user);
}
export function eligibleKeyPlan(team: any): boolean {
  const plan = String(team?.assigned_plan?.slug || team?.subscription_plan || "FREE").toUpperCase();
  return team?.slug === "basalthq" || plan !== "FREE";
}
export const publicApiKeyFields = {
  id: true, tenant_id: true, name: true, key_prefix: true, status: true,
  created_by: true, createdAt: true, last_used: true, updatedAt: true,
} as const;
