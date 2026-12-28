"use server";
import {serverTask,taskAccess} from "@/lib/project-task-boundary";
import {prismadb} from "@/lib/prisma";
export async function convertTaskToAccount(id:string){return serverTask<{success:boolean,message:string,accountId?:string}>({success:false,message:"Task unavailable"},async a=>{await taskAccess(prismadb,a,id,true);return {success:false,message:"Account conversion requires verified CRM relationship and duplicate review"};});}
