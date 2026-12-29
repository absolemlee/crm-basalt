"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {listReports} from "@/lib/report-boundary";
export const getSavedReports=async()=>serverTask([] as Awaited<ReturnType<typeof listReports>>,a=>listReports(a));
