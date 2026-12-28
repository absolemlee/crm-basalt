import {serverTask,visibleTasks,taskComments} from "@/lib/project-task-boundary";
export const getTasksPastDue=()=>serverTask({getTaskPastDue:[] as any[],getTaskPastDueInSevenDays:[] as any[]},async a=>{
 const now=Date.now(),week=now+7*86400000,rows=await visibleTasks(a,a.userId),late:any[]=[],upcoming:any[]=[];
 for(const t of rows){if(t.taskStatus==="COMPLETE"||!t.dueDateAt||t.dueDateAt.getTime()>=week)continue;const v={...t,comments:await taskComments(a,t.id)};(t.dueDateAt.getTime()<=now?late:upcoming).push(v);}
 return {getTaskPastDue:late,getTaskPastDueInSevenDays:upcoming};
});
