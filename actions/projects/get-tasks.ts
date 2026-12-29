"use server";
import {serverTask,visibleTasks} from "@/lib/project-task-boundary";
import {prismadb} from "@/lib/prisma";
export const getTasks=async()=>serverTask([] as Awaited<ReturnType<typeof visibleTasks>>,a=>visibleTasks(a));
export const getTasksByMonth=async(startDate?:Date,endDate?:Date,departmentId?:string)=>serverTask([] as {name:string,Number:number}[],async a=>{
 const rows=await visibleTasks(a),counts:Record<string,number>={};
 for(const t of rows){if(!t.createdAt||startDate&&t.createdAt<startDate||endDate&&t.createdAt>endDate)continue;
 if(departmentId&&departmentId!=="all"&&!await prismadb.users.findFirst({where:{id:t.user??"",team_id:a.teamId,department_id:departmentId},select:{id:true}}))continue;
 const month=t.createdAt.toLocaleString("default",{month:"long"});counts[month]=(counts[month]??0)+1;}
 return Object.entries(counts).map(([name,Number])=>({name,Number}));
});
