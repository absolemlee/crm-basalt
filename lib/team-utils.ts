import { cache } from "react";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prismadb } from "@/lib/prisma";
import { verifyImpersonatedTeamId } from "@/lib/cookie-utils";
import { canSelectTenant, isObjectId, isPlatformPrincipal, isTenantManager, normalizedTeamRole } from "@/lib/tenant-policy";

export interface TeamContext {
    teamId: string | null;
    isGlobalAdmin: boolean;
    isPlatformAdmin: boolean;
    isImpersonating: boolean;
    teamRole: string;
    isAdmin: boolean;
    userId: string;
}

/** Resolve the authenticated, active user and their authorized tenant context. */
export const getCurrentUserTeamId = cache(async (): Promise<TeamContext | null> => {
    const session = await getServerSession(authOptions);
    if (!isObjectId(session?.user?.id) || !session.user.email || (session as any).error) return null;

    const user = await prismadb.users.findUnique({
        where: { id: session.user.id },
        select: {
            id: true, email: true, userStatus: true, mustChangePassword: true, team_id: true, is_admin: true,
            is_account_admin: true, team_role: true,
            assigned_team: { select: { id: true, status: true } },
        },
    });
    if (!user || user.userStatus !== "ACTIVE" || user.mustChangePassword || user.email.toLowerCase() !== session.user.email.toLowerCase()) return null;
    const platform = isPlatformPrincipal(user);
    let effectiveTeamId: string | null = user.assigned_team?.status === "ACTIVE" ? user.assigned_team.id : null;
    let isImpersonating = false;

    try {
        const { cookies } = await import("next/headers");
        const cookieStore = await cookies();
        const token = cookieStore.get("impersonated_team_id")?.value;
        if (token) {
            const verifiedId = await verifyImpersonatedTeamId(token, user.id);
            if (verifiedId) {
                const target = await prismadb.team.findUnique({
                    where: { id: verifiedId },
                    select: { id: true, parent_id: true, status: true },
                });
                if (target && canSelectTenant(user, target)) {
                    effectiveTeamId = target.id;
                    isImpersonating = true;
                }
            }
            if (!isImpersonating) {
                try { cookieStore.delete("impersonated_team_id"); } catch { /* Read-only cookie context. */ }
            }
        }
    } catch {
        // A missing request cookie store or failed lookup never widens the home-team boundary.
    }

    return {
        teamId: effectiveTeamId,
        isGlobalAdmin: !isImpersonating && platform,
        isPlatformAdmin: !isImpersonating && platform,
        isImpersonating,
        // Switching into a permitted child team does not create an OWNER privilege.
        teamRole: isImpersonating && platform ? "OWNER" : normalizedTeamRole(user),
        isAdmin: isTenantManager(user),
        userId: user.id,
    };
});
