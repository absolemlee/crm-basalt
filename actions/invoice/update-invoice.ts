"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {changeInvoice} from "@/lib/invoice-boundary";
import {revalidatePath} from "next/cache";
export async function updateInvoice(id:string,data:FormData){return serverTask<{success?:boolean;error?:string}>({error:"Invoice unavailable or requires review"},async a=>{const r=await changeInvoice(a,id,{partner:data.get("partner"),amount:data.get("amount"),payment_status:data.get("payment_status")});revalidatePath("/invoice");return r;});}
