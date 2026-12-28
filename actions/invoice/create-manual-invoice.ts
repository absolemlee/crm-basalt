"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {manualInvoice} from "@/lib/invoice-boundary";
import {revalidatePath} from "next/cache";
export async function createManualInvoice(data:FormData){return serverTask<{success?:boolean;invoiceId?:string;error?:string}>({error:"Invoice unavailable or requires review"},async a=>{const r=await manualInvoice(a,{number:data.get("number"),amount:data.get("amount"),description:data.get("description")??"Manual Invoice",opportunityId:data.get("opportunityId")});revalidatePath("/invoice");return r;});}
