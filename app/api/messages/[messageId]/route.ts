import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { browserCampaignActor,campaignBody,campaignError,problem,type DB } from "@/lib/campaign-policy";
import { getMessage,messageRecipients,messageContent,validateParent,safeMessageView } from "@/lib/internal-message-policy";
type Context={params:Promise<{messageId:string}>};
export async function PATCH(req:Request,{params}:Context){
    try{
        const a=await browserCampaignActor(req),id=(await params).messageId,b=await campaignBody(req);
        const result=await prismadb.$transaction(async(db:DB)=>{
            const m=await getMessage(db,a,id),sender=m.sender_id===a.userId,recipient=m.recipients.some(r=>r.recipient_id===a.userId);
            if(b.action==="update_draft"){
                if(!sender||m.status!=="DRAFT")return problem(409,"Only your draft can be edited");
                const status=b.status??"DRAFT";
                if(status!=="DRAFT"&&status!=="SENT")return problem(400,"Invalid draft status");
                const content=messageContent({subject:b.subject??m.subject,body_text:b.body_text??m.body_text,body_html:b.body_html??m.body_html,priority:b.priority??m.priority,labels:m.labels},status==="DRAFT");
                const ids=await messageRecipients(db,a,b.recipient_ids??m.recipients.map(r=>r.recipient_id));
                if(status==="SENT"&&!ids.length)return problem(400,"Select a team recipient");
                await validateParent(db,a,m.parent_id,ids);
                const changed=await db.internalMessage.updateMany({where:{id,team_id:a.teamId,sender_id:a.userId,status:"DRAFT"},data:{...content,status,sentAt:status==="SENT"?new Date():null}});
                if(changed.count!==1)return problem(409,"Message changed");
                await db.internalMessageRecipient.deleteMany({where:{message_id:id}});
                if(ids.length)await db.internalMessageRecipient.createMany({data:ids.map(recipient_id=>({message_id:id,recipient_id,recipient_type:"TO"}))});
                const updated=await db.internalMessage.findUnique({where:{id},include:{recipients:true}});
                if(!updated)return problem(409,"Message unavailable");
                await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:id,action:status==="SENT"?"INTERNAL_MESSAGE_SENT":"INTERNAL_MESSAGE_DRAFT_UPDATED"}});
                return safeMessageView(db,a,updated);
            }
            if(["archive","delete","restore"].includes(b.action)){
                if(recipient&&m.status!=="DRAFT")await db.internalMessageRecipient.updateMany({where:{message_id:id,recipient_id:a.userId,message:{is:{id,team_id:a.teamId,status:{not:"DRAFT"}}}},data:b.action==="archive"?{is_archived:true}:b.action==="delete"?{is_deleted:true}:{is_deleted:false,is_archived:false}});
                if(sender){
                    const labels=b.action==="restore"?m.labels.filter(l=>l!=="trash"&&l!=="archived"):Array.from(new Set([...m.labels,b.action==="archive"?"archived":"trash"]));
                    await db.internalMessage.updateMany({where:{id,team_id:a.teamId,sender_id:a.userId},data:{labels}});
                }
                return {success:true};
            }
            if(recipient&&m.status!=="DRAFT"&&typeof b.is_read==="boolean"){
                await db.internalMessageRecipient.updateMany({where:{message_id:id,recipient_id:a.userId,message:{is:{team_id:a.teamId,status:{not:"DRAFT"}}}},data:{is_read:b.is_read,read_at:b.is_read?new Date():null}});
                return {success:true};
            }
            return problem(400,"Invalid action");
        });
        return NextResponse.json(result);
    }catch(e){return campaignError(e);}
}
export async function DELETE(req:Request,{params}:Context){
    try{
        const a=await browserCampaignActor(req),id=(await params).messageId;
        await prismadb.$transaction(async(db:DB)=>{
            const m=await getMessage(db,a,id);
            // Sender can hide their own copy without destroying another participant's message.
            if(m.sender_id===a.userId)await db.internalMessage.updateMany({where:{id,team_id:a.teamId,sender_id:a.userId},data:{labels:Array.from(new Set([...m.labels,"purged"]))}});
            if(m.recipients.some(r=>r.recipient_id===a.userId))await db.internalMessageRecipient.updateMany({where:{message_id:id,recipient_id:a.userId,message:{is:{team_id:a.teamId}}},data:{is_deleted:true,is_archived:true,is_hidden:true}});
            await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:id,action:"INTERNAL_MESSAGE_HIDDEN"}});
        });
        return NextResponse.json({success:true,message:"Removed from your view; message retained"});
    }catch(e){return campaignError(e);}
}
