"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {scopedRecentFiles} from "@/lib/scoped-insights";
export const getRecentFiles=async()=>serverTask([] as Awaited<ReturnType<typeof scopedRecentFiles>>,a=>scopedRecentFiles(a));
