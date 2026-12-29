"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {browserList} from "@/lib/browser-crm";
export const getOpportunitiesFull=async()=>serverTask([] as any[],a=>browserList(a,"opportunities"));
