"use server";
import {serverTask,visibleTasks} from "@/lib/project-task-boundary";
export const getDailyTasks=async()=>serverTask([] as Awaited<ReturnType<typeof visibleTasks>>,async a=>(await visibleTasks(a,a.userId)).filter(t=>t.taskStatus!=="COMPLETE"&&(!t.dueDateAt||+t.dueDateAt<=Date.now()+7*86400000)));
