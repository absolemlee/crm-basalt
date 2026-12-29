"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {insightSummary,emptySummary} from "@/lib/scoped-insights";
export type DashboardCounts=typeof emptySummary;
export const getSummaryCounts=async(from?:Date,to?:Date):Promise<DashboardCounts>=>serverTask({...emptySummary,partial:true},a=>insightSummary(a,from,to));
