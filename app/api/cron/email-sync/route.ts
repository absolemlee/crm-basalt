import { resolveMailboxActor } from "@/lib/mailbox-sync";
import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { requireCronAuth } from "@/lib/api-auth-guard";
import { syncGmailForUser, syncOutlookForUser } from "@/actions/crm/sync-emails";

export const maxDuration = 300; // Allow 5 minutes max for batch syncing

/**
 * GET /api/cron/email-sync
 * Iterates through all users with connected email accounts and triggers sync.
 */
export async function GET(req: Request) {
    const cronAuth = requireCronAuth(req);
    if (cronAuth instanceof Response) return cronAuth;

    try {
        // Find users with Gmail tokens
        const gmailUsers = await prismadb.gmail_Tokens.findMany({
            select: { user: true }
        });

        // Find users with Microsoft tokens
        const microsoftUsers = await prismadb.microsoft_Tokens.findMany({
            select: { user: true }
        });

        const results = {
            gmail: { success: 0, failed: 0 },
            outlook: { success: 0, failed: 0 },
            totalLeadsUpdated: 0
        };

        // Sync Gmail users
        for (const token of gmailUsers) {
            if (!token.user) continue;
            const actor = await resolveMailboxActor(token.user);
            if (!actor) { results.gmail.failed++; continue; }
            const res = await syncGmailForUser(actor, 3); // Last 3 days for cron
            if (res.success) {
                results.gmail.success++;
                results.totalLeadsUpdated += res.leadsUpdated || 0;
            } else {
                results.gmail.failed++;
            }
        }

        // Sync Outlook users
        for (const token of microsoftUsers) {
            if (!token.user) continue;
            const actor = await resolveMailboxActor(token.user);
            if (!actor) { results.outlook.failed++; continue; }
            const res = await syncOutlookForUser(actor, 3);
            if (res.success) {
                results.outlook.success++;
                results.totalLeadsUpdated += res.leadsUpdated || 0;
            } else {
                results.outlook.failed++;
            }
        }

        return NextResponse.json({
            status: "Batch sync complete",
            results
        }, { status: 200 });

    } catch (error: any) {
        console.error("Critical error in email sync cron");
        return NextResponse.json({ error: "Mailbox sync failed" }, { status: 500 });
    }
}
