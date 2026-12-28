/**
 * Centralized API Authentication Guard
 *
 * Provides a lightweight wrapper that enforces `getServerSession` on API route
 * handlers. Import `requireApiAuth()` at the top of any handler to get a
 * guaranteed session (or an automatic 401 response).
 *
 * Usage:
 * ```ts
 * import { requireApiAuth } from "@/lib/api-auth-guard";
 *
 * export async function GET() {
 *   const session = await requireApiAuth();
 *   if (session instanceof Response) return session; // 401
 *   // session is now a valid Session object
 * }
 * ```
 */
import { getServerSession, Session } from "next-auth";
import { authOptions } from "@/lib/auth";
import { NextResponse } from "next/server";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { isObjectId } from "@/lib/tenant-policy";
import { timingSafeEqual } from "node:crypto";

/**
 * Verifies the caller has a valid server-side session.
 *
 * @returns A `Session` on success, or a `NextResponse` (401) on failure.
 *          Callers should check `instanceof Response` and return early.
 */
export async function requireApiAuth(): Promise<Session | NextResponse> {
    const session = await getServerSession(authOptions);

    if (!isObjectId(session?.user?.id) || session.user.userStatus !== "ACTIVE" || (session as any).error) {
        return NextResponse.json(
            { error: "Unauthorized — valid session required" },
            { status: 401 }
        );
    }

    if (session.user.mustChangePassword) return NextResponse.json({ error: "Password change required" }, { status: 403 });
    return session;
}

/**
 * Verifies the caller has admin privileges in the current session.
 *
 * @returns A `Session` on success, or a `NextResponse` (401/403) on failure.
 */
export async function requireAdminAuth(): Promise<Session | NextResponse> {
    const session = await requireApiAuth();
    if (session instanceof NextResponse) return session;

    const actor = await getCurrentUserTeamId();
    if (!actor?.isAdmin || actor.teamRole === "VIEWER" || (!actor.teamId && !actor.isPlatformAdmin)) {
        return NextResponse.json(
            { error: "Forbidden — admin privileges required" },
            { status: 403 }
        );
    }

    return session;
}

/**
 * Verifies cron requests by checking the `Authorization` header against
 * CRON_SECRET. Use this for `/api/cron/*` endpoints.
 *
 * @returns `true` if authorized, or a `NextResponse` (401) if not.
 */
export function requireCronAuth(request: Request): true | NextResponse {
    const cronSecret = process.env.CRON_SECRET;
    const authHeader = request.headers.get("authorization");

    if (!cronSecret?.trim()) {
        console.error("[requireCronAuth] CRON_SECRET is not set");
        return NextResponse.json(
            { error: "Server misconfiguration" },
            { status: 500 }
        );
    }

    const expected = Buffer.from(`Bearer ${cronSecret}`);
    const supplied = Buffer.from(authHeader || "");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        return NextResponse.json(
            { error: "Unauthorized — invalid cron secret" },
            { status: 401 }
        );
    }

    return true;
}
