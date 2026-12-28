import {prismadb} from "@/lib/prisma";
import {resolveMailboxActor} from "@/lib/mailbox-sync";
import {isObjectId,leadScope,contactMutationScope} from "@/lib/tenant-policy";
import type {DB} from "@/lib/campaign-policy";
export async function recordVerifiedOpen(token:string){
    if(!/^[A-Za-z0-9_-]{16,200}$/.test(token))return false;
    try{
        return await prismadb.$transaction(async(db:DB)=>{
            const items=await db.crm_Outreach_Items.findMany({where:{tracking_token:token},take:2});
            if(items.length!==1)return false;
            const item=items[0];
            if(item.channel!=="EMAIL"||!item.message_id||item.openedAt||!["SENT","DELIVERED"].includes(item.status)||item.unsubscribed_at||item.repliedAt)return false;
            const campaign=await db.crm_Outreach_Campaigns.findFirst({where:{id:item.campaign,status:{not:"ARCHIVED"}}});
            if(!campaign||!isObjectId(campaign.team_id)||!isObjectId(campaign.user))return false;
            const actor=await resolveMailboxActor(campaign.user,db);
            if(!actor||actor.teamId!==campaign.team_id)return false;
            if(campaign.manifest_locked&&(!item.lead||!campaign.manifest_lead_ids.includes(item.lead)))return false;
            if(item.lead&&!await db.crm_Leads.findFirst({where:{id:item.lead,...leadScope(actor)},select:{id:true}}))return false;
            if(item.contact_id&&!await db.crm_Contacts.findFirst({where:{id:item.contact_id,...contactMutationScope(actor)},select:{id:true}}))return false;
            if(item.account_id&&!await db.crm_Accounts.findFirst({where:{id:item.account_id,team_id:actor.teamId},select:{id:true}}))return false;
            if(!item.lead&&!item.contact_id)return false;
            // Only a durable confirmed initial delivery receipt can authorize an engagement pixel.
            if(!await db.outboundDeliveryAttempt.findFirst({where:{key:item.id+":0",teamId:actor.teamId,campaignId:campaign.id,itemId:item.id,status:"SENT",messageId:item.message_id}}))return false;
            const changed=await db.crm_Outreach_Items.updateMany({where:{id:item.id,campaign:campaign.id,tracking_token:token,status:{in:["SENT","DELIVERED"]},
                AND:[{OR:[{openedAt:null},{openedAt:{isSet:false}}]},{OR:[{unsubscribed_at:null},{unsubscribed_at:{isSet:false}}]},{OR:[{repliedAt:null},{repliedAt:{isSet:false}}]}],assigned_campaign:{is:{team_id:actor.teamId}}},data:{openedAt:new Date(),status:"OPENED"}});
            if(changed.count!==1)return false;
            const counted=await db.crm_Outreach_Campaigns.updateMany({where:{id:campaign.id,team_id:actor.teamId},data:{emails_opened:{increment:1}}});
            if(counted.count!==1)throw new Error("Campaign changed");
            await db.systemActivity.create({data:{team_id:actor.teamId,userId:actor.userId,action:"EMAIL_PIXEL_OPENED",resource:item.id}});
            return true;
        });
    }catch{return false;}
}
