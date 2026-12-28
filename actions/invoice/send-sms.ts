"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {accessInvoice} from "@/lib/invoice-boundary";
import {prismadb} from "@/lib/prisma";
export async function sendInvoiceSMS(id:string,_phone:string){return serverTask<{success?:boolean;message?:string;error?:string}>({error:"Invoice unavailable"},async a=>{await accessInvoice(prismadb,a,id);return {error:"Verified transactional SMS transport and recipient consent required; no SMS sent"};});}
