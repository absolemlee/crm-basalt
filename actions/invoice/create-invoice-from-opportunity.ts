"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {invoiceFromOpp} from "@/lib/invoice-boundary";
import {revalidatePath} from "next/cache";
export type ActionResponse={success:boolean;data?:any;error?:string};
export async function createInvoiceFromOpportunity(id:string):Promise<ActionResponse>{return serverTask<ActionResponse>({success:false,error:"Invoice unavailable or requires review"},async a=>{const r=await invoiceFromOpp(a,id);revalidatePath("/invoice");return {success:true,data:{invoiceId:r.invoiceId}};});}
