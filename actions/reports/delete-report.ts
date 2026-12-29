"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {archiveReport} from "@/lib/report-boundary";
import {revalidatePath} from "next/cache";
export async function deleteReport(id:string){return serverTask<{success:boolean;error?:string}>({success:false,error:"Report unavailable"},async a=>{const r=await archiveReport(a,id);revalidatePath("/reports");return r;});}
