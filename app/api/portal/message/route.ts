import {NextResponse} from "next/server";
import {prismadb} from "@/lib/prisma";
import {browserCampaignActor,campaignBody,campaignError,problem,type DB} from "@/lib/campaign-policy";
import {managedPortal,linkedRecipient,noStore} from "@/lib/portal-access";
import {isObjectId} from "@/lib/tenant-policy";
import {sanitizeHtml} from "@/lib/sanitize-html";
import {canonicalEmail} from "@/lib/session-policy";
export async function POST(req:Request){
    try{
        const actor=await browserCampaignActor(req);
        const b=await campaignBody(req);
        if(typeof b.subject!=="string"||!b.subject.trim()||b.subject.length>200||typeof b.bodyText!=="string"||!b.bodyText.trim()||b.bodyText.length>50000)return problem(400,"Subject and message required");
        if(b.sendSms)return problem(409,"Transactional SMS notification transport requires independent verification; no message created");
        if(!Array.isArray(b.recipientIds)||!b.recipientIds.length||b.recipientIds.length>100||!b.recipientIds.every(isObjectId))return problem(400,"Select explicit recipients");
        for(const html of [b.bodyHtml,b.mobileHtml])if(html!==undefined&&html!==null&&(typeof html!=="string"||html.length>50000))return problem(400,"Invalid message HTML");
        return await prismadb.$transaction(async(db:DB)=>{
            const p=await managedPortal(db,actor,b.portalId);
            const ids=Array.from(new Set<string>(b.recipientIds));
            for(const id of ids){
                const r=await linkedRecipient(db,actor,p.id,id);
                const lead=await db.crm_Leads.findFirst({where:{id:r.lead!,team_id:actor.teamId},select:{email:true,opt_out:true}});
                if(r.is_opted_out||!lead||lead.opt_out||canonicalEmail(lead.email)!==canonicalEmail(r.email))return problem(409,"Recipient unavailable");
            }
            const user=await db.users.findFirst({where:{id:actor.userId,team_id:actor.teamId},select:{name:true,email:true}});
            const msg=await db.crm_Portal_Message.create({data:{portal:p.id,subject:b.subject.trim(),body_text:b.bodyText,
                body_html:b.bodyHtml?sanitizeHtml(b.bodyHtml):null,mobile_html:b.mobileHtml?sanitizeHtml(b.mobileHtml):null,sender_name:user?.name||"Support",sender_email:user?.email}});
            await db.crm_Portal_Message_Recipient.createMany({data:ids.map(recipient=>({message:msg.id,recipient}))});
            await db.systemActivity.create({data:{team_id:actor.teamId,userId:actor.userId,resource:msg.id,action:"MESSAGE_PORTAL_PUBLISHED"}});
            return NextResponse.json({success:true,message:{id:msg.id,subject:msg.subject},recipients:{total:ids.length,linked:ids.length,smsSent:0}},{headers:noStore});
        });
    }catch(e){return campaignError(e);}
}
