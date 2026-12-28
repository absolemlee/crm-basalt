"use server";
import { mailboxBrowserActor } from "@/lib/mailbox-connection";
import { changeLeadStage } from "@/lib/lead-conversion";
import { CampaignError } from "@/lib/campaign-policy";
import { revalidatePath } from "next/cache";
export async function updateLeadPipelineStage(leadId:string,newStage:unknown){
    try{
        const actor=await mailboxBrowserActor();
        if(!actor)return {success:false,error:"Unauthorized"};
        await changeLeadStage(actor,leadId,newStage);
        revalidatePath("/crm/leads");return {success:true};
    }catch(e){return {success:false,error:e instanceof CampaignError?e.message:"Lead conversion unavailable"};}
}
