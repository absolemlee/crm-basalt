"use server";
import {serverTask,updateProjectTask} from "@/lib/project-task-boundary";
import {revalidatePath} from "next/cache";
export const markTaskComplete=async(id:string)=>serverTask<{success:boolean,error?:string}>({success:false,error:"Task unavailable"},async a=>{await updateProjectTask(a,id,{taskStatus:"COMPLETE"});revalidatePath("/crm/dashboard");revalidatePath("/");return {success:true};});
