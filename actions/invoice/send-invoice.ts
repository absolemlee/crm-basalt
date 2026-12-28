"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {accessInvoice} from "@/lib/invoice-boundary";
import {prismadb} from "@/lib/prisma";
export async function sendInvoice(id:string,_email:string){return serverTask<{success?:boolean;message?:string;error?:string}>({error:"Invoice unavailable"},async a=>{await accessInvoice(prismadb,a,id);return {error:"Verified financial delivery and recipient required; no email sent"};});}
