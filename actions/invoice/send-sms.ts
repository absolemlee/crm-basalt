"use server";
import {mailboxBrowserActor} from "@/lib/mailbox-connection";
import {prismadb} from "@/lib/prisma";
import {isObjectId} from "@/lib/tenant-policy";
export async function sendInvoiceSMS(invoiceId:string,phone:string):Promise<{error?:string;success?:boolean;message?:string}>{
    try{
        const actor=await mailboxBrowserActor();
        if(!actor||!actor.isAdmin)return {error:"Unauthorized"};
        if(!isObjectId(invoiceId))return {error:"Invalid invoice"};
        const invoice=await prismadb.invoices.findFirst({where:{id:invoiceId,team_id:actor.teamId},select:{id:true}});
        if(!invoice)return {error:"Invoice unavailable"};
        return {error:"Verified transactional SMS transport and recipient consent required; no SMS sent"};
    }catch{return {error:"Invoice notification unavailable"};}
}
