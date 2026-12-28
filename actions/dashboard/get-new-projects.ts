"use server";
import {serverTask,visibleTasks} from "@/lib/project-task-boundary";
import {scopedRows} from "@/lib/scoped-insights";
import {plain} from "@/lib/brand-boundary";
export const getNewProjects=async()=>serverTask([] as any[],async a=>{
 const projects=(await scopedRows(a,"projects")).rows.sort((x,y)=>+new Date(y.updatedAt??0)-+new Date(x.updatedAt??0)).slice(0,10),tasks=await visibleTasks(a);
 return projects.map(b=>{const t=tasks.filter(x=>x.board?.id===b.id);return{id:b.id,project:b.id,assignedAt:b.createdAt,board:{id:b.id,title:plain(b.title,255),description:plain(b.description,1000),status:b.status},taskCount:t.length,progression:t.length?Math.round(t.filter(x=>x.taskStatus==="COMPLETE").length/t.length*100):0};});
});
