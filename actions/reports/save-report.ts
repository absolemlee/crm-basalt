"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {saveNote} from "@/lib/report-boundary";
import {revalidatePath} from "next/cache";
export async function saveReport(data:{title:string;content:string;prompt?:string;filters?:any}){return serverTask<{success:boolean;report?:any;error?:string}>({success:false,error:"Report unavailable or invalid"},async a=>{const r=await saveNote(a,data);revalidatePath("/reports");return r;});}
