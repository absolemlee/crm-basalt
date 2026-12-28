import {NextResponse} from "next/server";
import {prismadb} from "@/lib/prisma";
import {browserCampaignActor,campaignBody,campaignError,problem,type DB} from "@/lib/campaign-policy";
import {authorizedLead} from "@/lib/lead-conversion";
import {e164} from "@/lib/sms-dispatch";
export async function POST(req:Request){
    try{
        const actor=await browserCampaignActor(req);
        if(!actor.isAdmin)return problem(403,"Tenant manager required");
        const b=await campaignBody(req);
        return await prismadb.$transaction(async(db:DB)=>{
            const lead=await authorizedLead(db,actor,b.leadId);
            if(!e164(lead.phone)||b.phone!==lead.phone)return problem(400,"Exact stored phone required");
            const key={teamId:actor.teamId,leadId:lead.id,phone:lead.phone};
            if(b.action==="revoke"){
                await db.smsRecipientConsent.updateMany({where:{teamId:actor.teamId,phone:lead.phone},data:{revokedAt:new Date()}});
                await db.smsPhoneSuppression.upsert({where:{teamId_phone:{teamId:actor.teamId,phone:lead.phone}},create:{teamId:actor.teamId,phone:lead.phone,eventKey:"manager:"+actor.userId},update:{}});
                await db.crm_Leads.updateMany({where:{team_id:actor.teamId,phone:lead.phone},data:{opt_out:true}});
                await db.systemActivity.create({data:{team_id:actor.teamId,userId:actor.userId,resource:lead.id,action:"SMS_CONSENT_REVOKED"}});
                return NextResponse.json({revoked:true});
            }
            // Manager may record existing independently obtained affirmative permission, never manufacture it from email opt-in.
            const grantedAt=new Date(b.grantedAt);
            if(b.action!=="record"||b.attestsExplicitMarketingSmsConsent!==true||typeof b.evidenceRef!=="string"||!b.evidenceRef.trim()||b.evidenceRef.length>256||
                typeof b.grantedAt!=="string"||!Number.isFinite(+grantedAt)||grantedAt>new Date())return problem(400,"Explicit SMS permission and evidence reference required");
            if(lead.opt_out||await db.smsPhoneSuppression.findUnique({where:{teamId_phone:{teamId:actor.teamId,phone:lead.phone}}}))return problem(409,"Suppressed phone requires independent re-consent review");
            if(await db.smsRecipientConsent.findUnique({where:{teamId_leadId_phone:key}}))return problem(409,"Existing consent evidence retained");
            await db.smsRecipientConsent.create({data:{...key,evidenceRef:b.evidenceRef.trim(),grantedAt,recordedBy:actor.userId}});
            await db.systemActivity.create({data:{team_id:actor.teamId,userId:actor.userId,resource:lead.id,action:"SMS_CONSENT_ATTESTED"}});
            return NextResponse.json({recorded:true});
        });
    }catch(e){return campaignError(e);}
}
