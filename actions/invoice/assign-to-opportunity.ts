"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {linkInvoice} from "@/lib/invoice-boundary";
import {revalidatePath} from "next/cache";
export async function assignInvoiceToOpportunity(id:string,opp:string,type="crm_opportunity"){return serverTask<{success?:boolean;error?:string}>({error:"Invoice relationship unavailable or requires review"},async a=>{const r=await linkInvoice(a,id,opp,type);revalidatePath("/invoice");return r;});}
