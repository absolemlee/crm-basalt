"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {accessInvoice} from "@/lib/invoice-boundary";
import {prismadb} from "@/lib/prisma";
export async function generateSurgeLink(id:string){return serverTask<{success:boolean;url?:string;error?:string}>({success:false,error:"Invoice unavailable"},async a=>{await accessInvoice(prismadb,a,id);return {success:false,error:"Settlement integration is retired; no payment session created"};});}
