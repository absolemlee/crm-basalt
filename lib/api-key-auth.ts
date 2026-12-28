import { NextRequest } from "next/server";
import { prismadb } from "@/lib/prisma";
import bcrypt from "bcryptjs";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { eligibleKeyIssuer, eligibleKeyPlan, extractApiKey } from "@/lib/api-key-policy";

export interface ApiKeyAuth { tenantId: string; apiKeyId: string; issuerId: string; issuerVersion: number; }
type KeyResult = { auth: ApiKeyAuth; status: 200 } | { auth: null; status: 401 | 429 | 503 };

const redis = (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN)
  ? new Redis({ url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN })
  : null;

async function auditKey(req: Request | NextRequest, auth: ApiKeyAuth | null, status: number) {
  try {
    const endpoint = new URL(req.url).pathname.slice(0, 300);
    const method = req.method || "UNKNOWN";
    const ip = req.headers.get("x-forwarded-for")?.slice(0, 200);
    const userAgent = req.headers.get("user-agent")?.slice(0, 300);
    if (auth) {
      await prismadb.crm_ApiLogs.create({
        data: { tenant_id: auth.tenantId, api_key_id: auth.apiKeyId, endpoint, method, status_code: status, ip_address: ip, user_agent: userAgent },
      });
    } else {
      // Unknown/invalid credentials have no trustworthy tenant ID. Do not
      // invent one or write a token, prefix or credential hash into audit data.
      await prismadb.systemActivity.create({
        data: { action: "API_KEY_DENIED", resource: "api_key", details: JSON.stringify({ endpoint, method, status }), ipAddress: ip, userAgent },
      });
    }
  } catch {
    console.error("[API_KEY_AUDIT] Could not record authorization decision");
  }
}

/** Shared implementation for both API-key entry points. */
export async function authorizeApiKey(req: Request | NextRequest): Promise<KeyResult> {
  const raw = extractApiKey(req.headers.get("authorization"));
  if (!raw) { await auditKey(req, null, 401); return { auth: null, status: 401 }; }
  try {
    const candidates = await prismadb.crm_ApiKeys.findMany({
      where: { key_prefix: raw.slice(0, 12), status: "ACTIVE" },
      select: {
        id: true, tenant_id: true, key_hash: true, created_by: true,
        user: { select: { id: true, team_id: true, team_role: true, is_admin: true, is_account_admin: true, userStatus: true, mustChangePassword: true, session_version: true, mfaEnabled: true, mfaSecret: true, authenticators: { select: { id: true } } } },
        team: { select: { id: true, status: true, slug: true, subscription_plan: true, assigned_plan: { select: { slug: true } } } },
      },
    });

    // Prefix collisions are expected; compare each full hash, never trust a prefix.
    for (const candidate of candidates) {
      let match = false;
      try { match = await bcrypt.compare(raw, candidate.key_hash); } catch { continue; }
      if (!match) continue;
      const auth = { tenantId: candidate.tenant_id, apiKeyId: candidate.id, issuerId: candidate.created_by, issuerVersion: candidate.user.session_version };
      // API and cookie identities must not disagree. Existing database
      // extensions can otherwise replace an explicit API tenant with a session tenant.
      const browserActor = req.headers.get("cookie") ? await getCurrentUserTeamId() : null;
      const authCookie = /(?:^|;\s*)(?:__Secure-)?next-auth\.session-token(?:\.\d+)?=/.test(req.headers.get("cookie") || "");
      if ((authCookie && !browserActor) || (browserActor && (browserActor.teamId !== auth.tenantId || browserActor.userId !== auth.issuerId || browserActor.isImpersonating)) ||
          !eligibleKeyIssuer(candidate.user, candidate.team, auth.tenantId) || !eligibleKeyPlan(candidate.team)) {
        await auditKey(req, auth, 401);
        return { auth: null, status: 401 };
      }

      if (redis) {
        const { resolveSlug } = await import("@/config/subscriptions");
        const plan = resolveSlug(candidate.team.assigned_plan?.slug || candidate.team.subscription_plan || "STARTER");
        const limit = plan === "GROWTH" ? 1500 : plan === "SCALE" ? 5000 : (plan === "ENTERPRISE" || plan === "EXEMPT") ? 100000 : 100;
        const rate = new Ratelimit({ redis, limiter: Ratelimit.fixedWindow(limit, "30 d"), analytics: true, prefix: "@upstash/ratelimit" });
        const now = new Date();
        const result = await rate.limit(`api_ratelimit:${auth.tenantId}:${now.getMonth()+1}_${now.getFullYear()}`);
        if (!result.success) { await auditKey(req, auth, 429); return { auth: null, status: 429 }; }
      }
      // Recheck key state at the point of authorization, including issuer and
      // team status in the update predicate. A concurrent revoke cannot succeed.
      const touched = await prismadb.crm_ApiKeys.updateMany({
        where: {
          id: auth.apiKeyId, tenant_id: auth.tenantId, created_by: candidate.created_by, status: "ACTIVE",
          team: { is: { id: auth.tenantId, status: "ACTIVE" } },
          user: { is: { id: candidate.created_by, team_id: auth.tenantId, userStatus: "ACTIVE", mustChangePassword: false,
            team_role: candidate.user.team_role, is_admin: candidate.user.is_admin, is_account_admin: candidate.user.is_account_admin, mfaEnabled: true, session_version: candidate.user.session_version } },
        },
        data: { last_used: new Date() },
      });
      if (touched.count !== 1) { await auditKey(req, auth, 401); return { auth: null, status: 401 }; }

      await auditKey(req, auth, 200);
      return { auth, status: 200 };
    }
    await auditKey(req, null, 401);
    return { auth: null, status: 401 };
  } catch {
    // Database/rate-limiter failures are not authorization.
    await auditKey(req, null, 503);
    return { auth: null, status: 503 };
  }
}

export async function authenticateApiKey(req: NextRequest | Request): Promise<ApiKeyAuth | null> {
  return (await authorizeApiKey(req)).auth;
}

export async function requireApiKey(req: NextRequest | Request) {
  const result = await authorizeApiKey(req);
  if (result.auth) return { auth: result.auth, error: null };
  const code = result.status === 429 ? "RATE_LIMITED" : result.status === 503 ? "UNAVAILABLE" : "UNAUTHORIZED";
  const message = result.status === 429 ? "Rate limit exceeded" : result.status === 503 ? "Authorization unavailable" : "Invalid or missing API key";
  return { auth: null, error: Response.json({ error: { code, message } }, { status: result.status }) };
}
