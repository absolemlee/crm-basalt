import type { DB } from "@/lib/campaign-policy";
import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { registerCronJob } from "@/lib/cron-scheduler";
import { browserCampaignActor,campaignBody,campaignError,campaignId,campaignScope,channels,manifest,validateLinks,confirmActor,getManaged,problem,safeString,safeJson,syncDraftManifest,auditCampaign,safeCampaignView } from "@/lib/campaign-policy";

export async function POST(req:Request){
    try{
        const actor=await browserCampaignActor(req), b=await campaignBody(req);
        const name=safeString(b.name??b.title,500)?.trim();
        if(!name)return problem(400,"Campaign name required");
        const ids=manifest(b.leadIds??[]), ch=channels(b.channels??["EMAIL"]);
        const status=b.status??"DRAFT";
        if(!["DRAFT","PENDING_APPROVAL","ACTIVE"].includes(status))return problem(400,"Invalid initial campaign status");
        const delay=b.followupConfig?.delayHours??72,max=b.followupConfig?.maxCount??2;
        if(!Number.isInteger(delay)||delay<1||delay>720||!Number.isInteger(max)||max<1||max>20)return problem(400,"Invalid follow-up configuration");
        const c=await prismadb.$transaction(async (db:DB)=>{
            await confirmActor(db,actor);
            const {board}=await validateLinks(db,actor,ids,b.poolId,b.projectId??b.campaignId,b.brandId,status==="ACTIVE",ch);
            if(status==="ACTIVE"&&board?.require_approval&&!actor.isAdmin)return problem(409,"Project requires manager approval");
            const brand=await db.teamBrandIdentity.findFirst({where:{team_id:actor.teamId,...(b.brandId?{id:b.brandId}:{is_default:true})},
                select:{company_name:true,logo_url:true,primary_brand_color:true,signature_html:true,resource_links:true}});
            const brandSnapshot=safeJson(b.campaignBranding)||{};
            const created=await db.crm_Outreach_Campaigns.create({data:{
                name,description:safeString(b.description,10000),status,user:actor.userId,team_id:actor.teamId,
                project:b.projectId??b.campaignId??null,pool:b.poolId??null,
                manifest_locked:true,manifest_lead_ids:ids,channels:ch,total_leads:ids.length,
                prompt_override:safeString(b.promptOverride??b.promptTemplate,20000),signature_html:safeString(b.signatureHtml,20000),
                resource_links:safeJson(b.resourceLinks),meeting_link:safeString(b.meetingLink,2000),signature_meta:safeJson(b.config),
                campaign_branding:{...(brand||{}),...(brandSnapshot as object)} as any,followup_enabled:b.followupConfig?.enabled!==false,
                followup_delay_hours:delay,followup_max_count:max,followup_prompt:safeString(b.followupConfig?.prompt,20000),
                voice_agent_id:safeString(b.voiceConfig?.agentId,200),voice_prompt:safeString(b.voiceConfig?.prompt,20000),
            }});
            if(ids.length)await db.crm_Outreach_Items.createMany({data:ids.flatMap(lead=>ch.map(channel=>({campaign:created.id,lead,channel,status:"PENDING" as const})))});
            await auditCampaign(db,actor,created.id,"CAMPAIGN_CREATED");
            return created;
        });
        if(c.status==="ACTIVE"&&c.followup_enabled)await registerCronJob({teamId:actor.teamId,userId:actor.userId,jobType:"AUTO_FOLLOWUP",campaignId:c.id,label:"Campaign follow-up",intervalMs:3600000}).catch(()=>{});
        return NextResponse.json({id:c.id,name:c.name,status:c.status,totalLeads:c.total_leads,message:"Campaign created successfully"});
    }catch(e){return campaignError(e);}
}
export async function PUT(req:Request){
    try{
        const actor=await browserCampaignActor(req),b=await campaignBody(req),id=campaignId(b.id);
        const c=await prismadb.$transaction(async (db:DB)=>{
            const existing=await getManaged(db,actor,id);
            if(existing.status!=="DRAFT"||(b.status&&b.status!=="DRAFT"))return problem(409,"Only untouched drafts can change their recipient manifest");
            const ids=manifest(b.leadIds??existing.manifest_lead_ids),ch=channels(b.channels??existing.channels);
            const pool=b.poolId===undefined?existing.pool:b.poolId,project=b.projectId===undefined?(b.campaignId??existing.project):b.projectId;
            await validateLinks(db,actor,ids,pool,project,b.brandId,false,ch);
            await syncDraftManifest(db,actor,id,ids,ch);
            const updated=await db.crm_Outreach_Campaigns.updateMany({where:{id,status:"DRAFT",...campaignScope(actor,true)},data:{
                name:safeString(b.name,500)?.trim()||existing.name,description:safeString(b.description,10000),project,pool,
                manifest_locked:true,manifest_lead_ids:ids,channels:ch,total_leads:ids.length,
                prompt_override:safeString(b.promptTemplate??b.promptOverride,20000),signature_html:safeString(b.signatureHtml,20000),
                resource_links:safeJson(b.resourceLinks),meeting_link:safeString(b.meetingLink,2000),signature_meta:safeJson(b.config)
            }});
            if(updated.count!==1)return problem(409,"Campaign changed");
            await auditCampaign(db,actor,id,"CAMPAIGN_DRAFT_UPDATED");
            return {id,name:safeString(b.name,500)?.trim()||existing.name,status:"DRAFT",totalLeads:ids.length};
        });
        return NextResponse.json({...c,message:"Sequence updated successfully"});
    }catch(e){return campaignError(e);}
}
export async function GET(req:Request){
    try{
        const actor=await browserCampaignActor(req,false);
        const campaigns=await prismadb.crm_Outreach_Campaigns.findMany({where:{...campaignScope(actor),status:{not:"ARCHIVED"}},orderBy:{createdAt:"desc"},take:200});
        return NextResponse.json({campaigns:await Promise.all(campaigns.map((c:Awaited<ReturnType<typeof getManaged>>)=>safeCampaignView(prismadb,actor,c)))});
    }catch(e){return campaignError(e);}
}
