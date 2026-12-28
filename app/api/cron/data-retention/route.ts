import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { requireCronAuth } from "@/lib/api-auth-guard";
import { systemLogger } from "@/lib/logger";

// Only the explicitly enumerated, ephemeral authorization-code cleanup is allowed.
// Dynamic model names and unrestricted deletes can erase evidence and tenant records.
// A retained policy requires an approved retention-specific workflow, including holds.
export async function GET(req: Request) {
    const authorized = requireCronAuth(req);
    if (authorized instanceof Response) return authorized;
    try {
        const pendingPolicies = await prismadb.dataRetentionPolicy.count({ where: { enabled: true } });
        const deletedOAuth = await prismadb.oauth_Authorization_Codes.deleteMany({
            where: { OR: [{ expiresAt: { lt: new Date() } }, { used: true }] }
        });
        return NextResponse.json({
            message: pendingPolicies ? "Dynamic retention policies require review" : "Authorization code cleanup completed",
            policies_applied: 0,
            policies_pending_review: pendingPolicies,
            deletedAuthorizationCodes: deletedOAuth.count,
        }, { status: pendingPolicies ? 409 : 200 });
    } catch (error) {
        systemLogger.error("[DATA_RETENTION]", error);
        return new NextResponse("Internal Server Error", { status: 500 });
    }
}
