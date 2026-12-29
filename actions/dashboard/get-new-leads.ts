"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {scopedRows} from "@/lib/scoped-insights";
import {plain} from "@/lib/brand-boundary";
export const getNewLeads=async()=>serverTask([] as any[],async a=>(await scopedRows(a,"leads")).rows.filter(r=>r.assigned_to===a.userId).sort((x,y)=>+new Date(y.createdAt??0)-+new Date(x.createdAt??0)).slice(0,50).map(r=>({id:r.id,firstName:plain(r.firstName,128),lastName:plain(r.lastName,128),company:plain(r.company,255),email:plain(r.email,320),phone:plain(r.phone,40),createdAt:r.createdAt,pipeline_stage:r.pipeline_stage})));
