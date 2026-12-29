"use server";

import { prismadb } from "@/lib/prisma";
import {serverTask} from "@/lib/project-task-boundary";
import {browserList} from "@/lib/browser-crm";
import {scopedRows} from "@/lib/scoped-insights";
import {isObjectId} from "@/lib/tenant-policy";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getCurrentUserTeamId } from "@/lib/team-utils";

export const getLeads=async()=>serverTask([] as any[],a=>browserList(a,"leads"));
export const getLeadsByMonth=async(from?:Date,to?:Date,departmentId?:string)=>serverTask([] as {name:string,Number:number}[],async a=>{
 const r=await scopedRows(a,"leads",{from,to});if(r.truncated)return [];
 const counts:Record<string,number>={};for(const o of r.rows){if(departmentId&&departmentId!=="all"&&(!isObjectId(departmentId)||o.assigned_department_id!==departmentId))continue;
 if(!o.createdAt)continue;const month=new Date(o.createdAt).toLocaleString("default",{month:"long",year:"numeric"});counts[month]=(counts[month]??0)+1;}
 return Object.entries(counts).map(([name,Number])=>({name,Number}));
});
