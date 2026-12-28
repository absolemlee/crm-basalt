import { NextResponse } from "next/server";
import { mailboxBrowserActor } from "@/lib/mailbox-connection";
import { getTeamCronJobs, registerCronJob, countActiveJobs } from "@/lib/cron-scheduler";
import { prismadb } from "@/lib/prisma";
import { isObjectId } from "@/lib/tenant-policy";

export async function GET(req: Request) {
    try {
        const actor = await mailboxBrowserActor();
        if (!actor) return new NextResponse("Unauthorized", { status: 401 });
        const url = new URL(req.url);
        const jobs = await getTeamCronJobs(actor.teamId, { status: url.searchParams.get("status") || undefined, jobType: url.searchParams.get("type") || undefined,
            userId: actor.isAdmin ? undefined : actor.userId });
        return NextResponse.json({ jobs, activeCount: actor.isAdmin ? await countActiveJobs(actor.teamId) : jobs.filter((j:any)=>j.status==="ACTIVE").length });
    } catch { return new NextResponse("Invalid job request", { status: 400 }); }
}
export async function POST(req: Request) {
    try {
        const actor = await mailboxBrowserActor();
        if (!actor) return new NextResponse("Unauthorized", { status: 401 });
        const body = await req.json();
        if (!body || body.campaignId && !isObjectId(body.campaignId)) return new NextResponse("Invalid job request", { status: 400 });
        const job = await registerCronJob({ teamId: actor.teamId, userId: actor.userId, jobType: body.jobType, label: typeof body.label === "string" ? body.label.slice(0,200) : undefined,
            campaignId: body.campaignId, intervalMs: body.intervalMs, cronExpression: typeof body.cronExpression === "string" ? body.cronExpression.slice(0,200) : undefined,
            maxRuns: body.maxRuns, expiresAt: body.expiresAt ? new Date(body.expiresAt) : undefined });
        return NextResponse.json({ job });
    } catch { return new NextResponse("Invalid or unauthorized job request", { status: 403 }); }
}
export async function PATCH(req: Request) {
    try {
        const actor = await mailboxBrowserActor();
        if (!actor) return new NextResponse("Unauthorized", { status: 401 });
        const body = await req.json();
        if (!isObjectId(body?.jobId)) return new NextResponse("Invalid job", { status: 400 });
        const where = { id: body.jobId, team_id: actor.teamId, ...(actor.isAdmin ? {} : { user_id: actor.userId }) };
        const job = await prismadb.crm_Cron_Jobs.findFirst({ where });
        if (!job) return new NextResponse("Job not found", { status: 404 });
        const data: any = {};
        if (body.action === "pause") data.status = "PAUSED";
        else if (body.action === "cancel") data.status = "COMPLETED";
        else if (body.action === "resume" || body.action === "update_interval") {
            const interval = body.action === "resume" ? job.interval_ms : body.intervalMs;
            if (!Number.isSafeInteger(interval) || interval < 60000 || interval > 30*86400000) return new NextResponse("Invalid interval", { status: 400 });
            if (job.campaign_id && !await prismadb.crm_Outreach_Campaigns.findFirst({ where: { id: job.campaign_id, team_id: actor.teamId,
                ...(actor.isAdmin ? {} : { OR: [{ user: actor.userId }, { assigned_users: { has: actor.userId } }] }) }, select: { id: true } })) return new NextResponse("Forbidden", { status: 403 });
            data.interval_ms = interval; data.next_run_at = new Date(Date.now()+interval);
            if (body.action === "resume") { data.status = "ACTIVE"; data.error_count = 0; }
        } else return new NextResponse("Invalid action", { status: 400 });
        const updated = await prismadb.crm_Cron_Jobs.updateMany({ where, data });
        return updated.count === 1 ? NextResponse.json({ job: await prismadb.crm_Cron_Jobs.findFirst({ where }) }) : new NextResponse("Job not found", { status: 404 });
    } catch { return new NextResponse("Job update failed", { status: 503 }); }
}
