"use server";

import { prismadb } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { REPORTABLE_OBJECTS } from "@/lib/reports-config";
import { systemLogger } from "@/lib/logger";

import {serverTask} from "@/lib/project-task-boundary";
import {visualPreview} from "@/lib/scoped-insights";
export async function runVisualReport(config:{objectType:string;fields:string[];filters:{field:string;operator:string;value:string}[];chartType:string}){
 return serverTask<{success:boolean;data?:any[];partial?:boolean;error?:string}>({success:false,error:"Report configuration or access unavailable"},a=>visualPreview(a,config));
}
export async function saveVisualReport(config: {
    title: string;
    objectType: string;
    fields: string[];
    filters: any;
    chartType: string;
    content: string; // Serialized preview or summary
}) {
    try {
        const session = await getServerSession(authOptions);
        if (!session?.user?.id) throw new Error("Unauthorized");

        const report = await prismadb.savedReport.create({
            data: {
                title: config.title,
                type: "VISUAL_REPORT",
                content: config.content,
                filters: {
                    objectType: config.objectType,
                    fields: config.fields,
                    filters: config.filters,
                    chartType: config.chartType
                },
                userId: session.user.id,
                teamId: (session.user as any).team_id
            }
        });

        return { success: true, reportId: report.id };
    } catch (error: any) {
        systemLogger.error("[SAVE_VISUAL_REPORT]", error);
        return { success: false, error: error.message };
    }
}
