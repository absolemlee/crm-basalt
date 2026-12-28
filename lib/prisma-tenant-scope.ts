import { applyTenantScope, isTenantModel, TenantBoundaryError } from "@/lib/tenant-db-policy";

const SESSION_COOKIE = /^(?:__Secure-)?(?:next-auth|authjs)\.session-token(?:\.\d+)?$/;

/**
 * Browser-session boundary shared by both clients. No-session requests still
 * need explicit route/service authorization (API keys, cron, webhooks, setup).
 * We deliberately do not grant a tenant from a caller-supplied header.
 */
export async function scopedPrismaOperation(model: string, operation: string, args: any, query: (args: any) => Promise<any>): Promise<any> {
  if (!isTenantModel(model)) return query(args);
  let store;
  try {
    const { cookies } = await import("next/headers");
    store = await cookies();
  } catch (error: any) {
    // Legitimate non-request tasks such as isolated schema/bootstrap jobs do
    // not have Next request storage. Other resolver failures are not ignored.
    if (typeof error?.message === "string" && /called outside a request scope|outside a request context/i.test(error.message)) {
      return query(args);
    }
    // Preserve Next.js dynamic-render bailout errors as well as real failures.
    throw error;
  }
  const hasSession = store.getAll().some(({ name }) => SESSION_COOKIE.test(name));
  if (!hasSession) return query(args);

  // Do not catch identity/database failures and fall back to an unscoped query.
  const { getCurrentUserTeamId } = await import("@/lib/team-utils");
  const actor = await getCurrentUserTeamId();
  if (!actor) throw new TenantBoundaryError("Invalid session");
  if (actor.isGlobalAdmin && actor.isPlatformAdmin && !actor.isImpersonating) {
    // Preserve existing platform-admin operations; routes must still explicitly
    // authorize each global operation. Tenant context switches never bypass.
    return query(args);
  }
  if (!actor.teamId) throw new TenantBoundaryError("No active tenant");
  return query(applyTenantScope(model, operation, args, actor.teamId));
}
