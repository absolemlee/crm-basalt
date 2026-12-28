"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {scopedRows,currentInsightCount} from "@/lib/scoped-insights";
export const getTasksCount=async()=>serverTask(0,a=>currentInsightCount(a,"tasks"));
export const getUsersTasksCount=async(id:string)=>serverTask(0,async a=>(await scopedRows(a,"tasks")).rows.filter(r=>r.user===id&&r.taskStatus!=="COMPLETE").length);
