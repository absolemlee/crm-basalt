"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {accessInvoice} from "@/lib/invoice-boundary";
import {prismadb} from "@/lib/prisma";
export async function verifySurgePayment(id:string){return serverTask<{success?:boolean;status?:string;message?:string;error?:string}>({error:"Invoice unavailable"},async a=>{await accessInvoice(prismadb,a,id);return {success:false,error:"Verified settlement integration unavailable; no payment state changed"};});}
