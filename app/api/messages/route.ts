import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { browserCampaignActor,campaignBody,campaignError,confirmActor,problem,type DB } from "@/lib/campaign-policy";
import { messageScope,messageRecipients,messageContent,validateParent,safeMessageView } from "@/lib/internal-message-policy";
import type { Prisma } from "@prisma/client";
export async function GET(req:Request){
    try{
        const actor=await browserCampaignActor(req,false);
        const messages=await prismadb.internalMessage.findMany({where:messageScope(actor),include:{recipients:true},orderBy:{createdAt:"desc"},take:100});
        const views=await Promise.all(messages.map((m:Prisma.InternalMessageGetPayload<{include:{recipients:true}}>)=>safeMessageView(prismadb,actor,m)));
        return NextResponse.json(views.filter(Boolean));
    }catch(e){return campaignError(e);}
}
export async function POST(req:Request){
    try{
        const actor=await browserCampaignActor(req),b=await campaignBody(req);
        if(b.send_email||b.trackClicks||b.trackOpens)return problem(409,"Use verified CRM email delivery; external email mirroring requires review");
        const status=b.status??"SENT";
        if(status!=="DRAFT"&&status!=="SENT")return problem(400,"Invalid initial message status");
        const content=messageContent(b,status==="DRAFT");
        const message=await prismadb.$transaction(async(db:DB)=>{
            await confirmActor(db,actor);
            const recipients=await messageRecipients(db,actor,b.recipient_ids,b.recipient_email);
            if(status==="SENT"&&!recipients.length)return problem(400,"Select a team recipient");
            const parent=await validateParent(db,actor,b.parent_id,recipients);
            const sender=await db.users.findFirst({where:{id:actor.userId,team_id:actor.teamId,userStatus:"ACTIVE"},select:{name:true,email:true}});
            if(!sender)return problem(401,"Sender unavailable");
            const m=await db.internalMessage.create({data:{...content,team_id:actor.teamId,sender_id:actor.userId,sender_name:sender.name,sender_email:sender.email,status,parent_id:parent,sentAt:status==="SENT"?new Date():null}});
            if(recipients.length)await db.internalMessageRecipient.createMany({data:recipients.map(recipient_id=>({message_id:m.id,recipient_id,recipient_type:"TO"}))});
            await db.systemActivity.create({data:{team_id:actor.teamId,userId:actor.userId,resource:m.id,action:status==="SENT"?"INTERNAL_MESSAGE_SENT":"INTERNAL_MESSAGE_DRAFT_CREATED"}});
            const stored=await db.internalMessage.findUnique({where:{id:m.id},include:{recipients:true}});
            if(!stored)return problem(409,"Message unavailable");
            return safeMessageView(db,actor,stored);
        });
        return NextResponse.json(message);
    }catch(e){return campaignError(e);}
}
