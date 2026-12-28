import {NextResponse} from "next/server";
import {prismadb} from "@/lib/prisma";
import {browserCampaignActor,campaignBody,campaignError,problem,confirmActor,type DB} from "@/lib/campaign-policy";
import {managedPortal,linkedRecipient,noStore,issueToken,tokenDigest,requireManager} from "@/lib/portal-access";
import {isObjectId,leadScope} from "@/lib/tenant-policy";
import {canonicalEmail} from "@/lib/session-policy";
const safeRecipient={id:true,portal:true,lead:true,email:true,phone:true,first_name:true,last_name:true,company:true,is_opted_out:true,token_expires_at:true,createdAt:true} as const;
export async function GET(req:Request){
    try{
        const actor=await browserCampaignActor(req,false);requireManager(actor);
        const qs=new URL(req.url).searchParams;
        const p=await managedPortal(prismadb,actor,qs.get("portalId"));
        const recipients=await prismadb.crm_Portal_Recipient.findMany({where:{portal:p.id,assigned_lead:{is:leadScope(actor)}},select:safeRecipient,orderBy:{createdAt:"desc"},take:200});
        return NextResponse.json({recipients},{headers:noStore});
    }catch(e){return campaignError(e);}
}
export async function POST(req:Request){
    try{
        const actor=await browserCampaignActor(req);requireManager(actor);
        const b=await campaignBody(req);
        if(b.recipients?.length)return problem(409,"Manual recipients require verified CRM records");
        if(!b.rotateRecipientId&&(!Array.isArray(b.leadIds)||!b.leadIds.length||b.leadIds.length>50||!b.leadIds.every(isObjectId)))return problem(400,"Select 1–50 stored leads");
        return await prismadb.$transaction(async(db:DB)=>{
            const p=await managedPortal(db,actor,b.portalId);
            if(b.rotateRecipientId){
                const r=await linkedRecipient(db,actor,p.id,b.rotateRecipientId);
                const l=await db.crm_Leads.findFirst({where:{id:r.lead!,...leadScope(actor)}});
                if(r.is_opted_out||!l||l.opt_out||canonicalEmail(l.email)!==canonicalEmail(r.email))return problem(409,"Recipient is unavailable");
                const token=issueToken("message");
                await db.crm_Portal_Recipient.updateMany({where:{id:r.id,portal:p.id,is_opted_out:false},data:{access_token:tokenDigest(token),token_expires_at:new Date(Date.now()+7*86400000)}});
                await db.systemActivity.create({data:{team_id:actor.teamId,userId:actor.userId,resource:r.id,action:"MESSAGE_PORTAL_LINK_ROTATED"}});
                return NextResponse.json({issued:[{recipientId:r.id,token}]},{headers:noStore});
            }
            const ids=Array.from(new Set<string>(b.leadIds));
            const leads=await db.crm_Leads.findMany({where:{id:{in:ids},...leadScope(actor)}});
            if(leads.length!==ids.length)return problem(404,"Recipient unavailable");
            const results=[],issued=[];
            for(const l of leads){
                const email=canonicalEmail(l.email);
                if(!email||l.opt_out)return problem(409,"Invalid or opted-out recipient");
                const matches=await db.crm_Portal_Recipient.findMany({where:{portal:p.id,email:{equals:email,mode:"insensitive"}},take:2});
                if(matches.length>1||matches.length===1&&matches[0].lead!==l.id)return problem(409,"Recipient identity conflict");
                if(matches.length){if(matches[0].is_opted_out)return problem(409,"Recipient opted out");results.push({id:matches[0].id,email,created:false});continue;}
                const token=issueToken("message");
                const r=await db.crm_Portal_Recipient.create({data:{portal:p.id,lead:l.id,email,phone:l.phone,first_name:l.firstName,last_name:l.lastName,company:l.company,access_token:tokenDigest(token),token_expires_at:new Date(Date.now()+7*86400000)},select:{id:true,email:true}});
                results.push({...r,created:true});issued.push({recipientId:r.id,token});
                await db.systemActivity.create({data:{team_id:actor.teamId,userId:actor.userId,resource:r.id,action:"MESSAGE_PORTAL_RECIPIENT_CREATED"}});
            }
            return NextResponse.json({success:true,created:issued.length,failed:0,results,issued},{headers:noStore});
        });
    }catch(e){return campaignError(e);}
}
export async function DELETE(req:Request){
    try{
        const actor=await browserCampaignActor(req);requireManager(actor);
        const id=new URL(req.url).searchParams.get("recipientId");
        if(!isObjectId(id))return problem(400,"Invalid recipient ID");
        return await prismadb.$transaction(async(db:DB)=>{
            await confirmActor(db,actor);
            const row=await db.crm_Portal_Recipient.findFirst({where:{id,assigned_portal:{is:{team_id:actor.teamId}}}});
            if(!row)return problem(404,"Recipient unavailable");
            await managedPortal(db,actor,row.portal);
            await db.crm_Portal_Recipient.updateMany({where:{id,portal:row.portal},data:{is_opted_out:true,opted_out_at:new Date(),token_expires_at:new Date()}});
            await db.systemActivity.create({data:{team_id:actor.teamId,userId:actor.userId,resource:id,action:"MESSAGE_PORTAL_RECIPIENT_REVOKED"}});
            return NextResponse.json({success:true},{headers:noStore});
        });
    }catch(e){return campaignError(e);}
}
