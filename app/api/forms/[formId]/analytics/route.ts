import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { startOfMonth, subMonths, format, eachDayOfInterval, startOfDay, endOfDay, subDays } from "date-fns";
import { actor, boundaryError } from "@/lib/brand-boundary";
import { managedForm } from "@/lib/form-boundary";
import { confirmActor } from "@/lib/campaign-policy";
import { systemLogger } from "@/lib/logger";

export async function GET(
    req: Request,
    { params }: { params: Promise<{ formId: string }> }
) {

    try {
        const a=await actor(req,false);
        const { formId } = await params;

        if (!formId) {
            return new NextResponse("Form ID is required", { status: 400 });
        }

        const form=await managedForm(prismadb,a,formId);

        // Calculate conversion rate
        const conversionRate = form.view_count > 0
            ? ((form.submission_count / form.view_count) * 100).toFixed(1)
            : "0.0";

        // Get chart data for the last 30 days
        const endDate = new Date();
        const startDate = subDays(endDate, 30);

        // Fetch views for the last 30 days
        const views = await prismadb.formView.findMany({
            where: {
                form_id: formId,
                viewedAt: { gte: startDate }
            },
            take:10000,select: { viewedAt: true }
        });

        // Fetch submissions for the last 30 days
        const submissions = await prismadb.formSubmission.findMany({
            where: {
                form_id: formId,team_id:a.teamId,
                createdAt: { gte: startDate }
            },
            take:10000,select: { createdAt: true }
        });

        // Aggregate data by day
        const dailyData = new Map<string, { views: number; submissions: number }>();
        const days = eachDayOfInterval({ start: startDate, end: endDate });

        // Initialize all days
        days.forEach(day => {
            const dateKey = format(day, "MMM dd");
            dailyData.set(dateKey, { views: 0, submissions: 0 });
        });

        // Count views
        (views as any[]).forEach(view => {
            const dateKey = format(new Date(view.viewedAt), "MMM dd");
            if (dailyData.has(dateKey)) {
                dailyData.get(dateKey)!.views++;
            }
        });

        // Count submissions
        (submissions as any[]).forEach(sub => {
            const dateKey = format(new Date(sub.createdAt), "MMM dd");
            if (dailyData.has(dateKey)) {
                dailyData.get(dateKey)!.submissions++;
            }
        });

        // Format for chart
        const chartData = Array.from(dailyData.entries()).map(([date, counts]) => ({
            date,
            "Visitors": counts.views,
            "Page Views": counts.views, // Tracking same metric for now as Tremor component uses this key often
            "Submissions": counts.submissions
        }));

        await confirmActor(prismadb,a);await managedForm(prismadb,a,formId);
        return NextResponse.json({
            kpi: [
                { title: "Total Views", metric: form.view_count, delta: "0", deltaType: "neutral" },
                { title: "Submissions", metric: form.submission_count, delta: "0", deltaType: "neutral" },
                { title: "Conversion Rate", metric: `${conversionRate}%`, delta: "0", deltaType: "neutral" },
            ],
            chartData
        });

    } catch (error) {
        return boundaryError(error);
    }
}
