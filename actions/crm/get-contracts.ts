"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {browserList,relatedBrowser} from "@/lib/browser-crm";
export const getContractsWithIncludes=async()=>serverTask([] as any[],a=>browserList(a,"contracts"));
export const getContractsByAccountId=async(id:string)=>serverTask([] as any[],a=>relatedBrowser(a,"accounts",id,"contracts"));
