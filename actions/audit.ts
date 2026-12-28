import "server-only";
// Trust-boundary: only server routes/actions may author audit events.

import { prismadb } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getCurrentUserTeamId } from "@/lib/team-utils";

import { headers } from "next/headers";
import { isObjectId } from "@/lib/tenant-policy";

export async function logActivityInternal(
    userId: string,
    action: string,
    resource: string,
    details?: string,
    team_id?: string
) {
    try {
        // If userId looks like an email (not a valid ObjectId), resolve it
        let resolvedUserId = userId;
        if (userId && userId.includes("@")) {
            const user = await prismadb.users.findUnique({
                where: { email: userId },
                select: { id: true }
            });
            if (user) {
                resolvedUserId = user.id;
            } else {
                // Can't resolve — skip logging rather than crash
                console.warn("[logActivityInternal] Could not resolve actor");
                return;
            }
        }

        if (!isObjectId(resolvedUserId) || (team_id != null && !isObjectId(team_id))) return;
        const headerList = await headers().catch(() => null);
        const ipAddress = (headerList?.get("x-forwarded-for") || headerList?.get("x-real-ip") || "unknown").slice(0, 200);
        const userAgent = (headerList?.get("user-agent") || "unknown").slice(0, 512);

        await prismadb.systemActivity.create({
            data: {
                userId: resolvedUserId,
                team_id,
                action,
                resource,
                details,
                ipAddress,
                userAgent,
            },
        });
    } catch (error) {
        console.error("Failed to log activity:", error);
    }
}

export async function logActivity(
    action: string,
    resource: string,
    details?: string
) {
    try {
        const session = await getServerSession(authOptions);
        const userId = (session?.user as any)?.id;
        const teamInfo = await getCurrentUserTeamId();
        if (!userId || !teamInfo || teamInfo.userId !== userId) return;
        await logActivityInternal(userId, action, resource, details, teamInfo.teamId || undefined);
    } catch (error) {
        console.error("Failed to log activity:", error);
    }
}

export async function getRecentActivities(limit = 50) {
    try {
        const twoWeeksAgo = new Date();
        twoWeeksAgo.setDate(twoWeeksAgo.getDate() - 14);

        const teamInfo = await getCurrentUserTeamId();
        if (!teamInfo?.teamId || !teamInfo.isAdmin) return [];

        const activities = await prismadb.systemActivity.findMany({
            where: {
                team_id: teamInfo.teamId,
                createdAt: {
                    gte: twoWeeksAgo
                }
            },
            take: Math.min(Math.max(Number.isSafeInteger(limit) ? limit : 50, 1), 100),
            orderBy: {
                createdAt: "desc",
            },
            include: {
                user: {
                    select: {
                        name: true,
                        email: true,
                        avatar: true,
                    },
                },
            },
        });

        return activities;
    } catch (error) {
        console.error("Failed to fetch activities:", error);
        return [];
    }
}
