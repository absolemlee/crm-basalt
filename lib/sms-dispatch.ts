import {createHash} from "node:crypto";
import {prismadb} from "@/lib/prisma";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {isObjectId,leadScope} from "@/lib/tenant-policy";
import {requireFeature} from "@/lib/require-feature";
import type {MailboxActor} from "@/lib/mailbox-sync";

export const e164=(v:unknown):v is string=>typeof v==="string"&&/^\+[1-9]\d{7,14}$/.test(v);
const hash=(x:string)=>createHash("sha256").update(x).digest("hex");
type SmsBinding={phone:string;arn:string;brandId:string;campaignId:string};
export function trustedSmsBinding(teamId:string):SmsBinding|null{
    let map:any;
    try{map=JSON.parse(process.env.UOC_SMS_TRANSPORT_MAP||"");}catch{return null;}
    if(!map||typeof map!=="object"||Array.isArray(map)||!Object.hasOwn(map,teamId))return null;
    const v=map[teamId];
    if(!v||!e164(v.phone)||typeof v.arn!=="string"||!/^arn:aws:sms-voice:[a-z0-9-]+:\d{12}:phone-number\/phone-[A-Za-z0-9-]+$/.test(v.arn)||
        typeof v.brandId!=="string"||!v.brandId||typeof v.campaignId!=="string"||!v.campaignId)return null;
    if(Object.values(map).filter((x:any)=>x?.phone===v.phone||x?.arn===v.arn).length!==1)return null;
    return {phone:v.phone,arn:v.arn,brandId:v.brandId,campaignId:v.campaignId};
}
export async function configuredSms(db:DB,a:MailboxActor){
    await confirmActor(db,a);
    const binding=trustedSmsBinding(a.teamId);
    const cfg=await db.teamSmsConfig.findUnique({where:{team_id:a.teamId}});
    if(!binding||!cfg?.sms_enabled||cfg.phone_number!==binding.phone||cfg.phone_number_arn!==binding.arn||
      cfg.brand_registration_id!==binding.brandId||cfg.campaign_registration_id!==binding.campaignId||
      cfg.brand_status!=="APPROVED"||cfg.campaign_status!=="APPROVED"||cfg.phone_number_status!=="ACTIVE"||
      cfg.campaign_use_case!=="MARKETING"||!Number.isInteger(cfg.daily_limit)||cfg.daily_limit!<=0)return null;
    return {...binding,dailyLimit:Math.min(cfg.daily_limit!,1000)};
}
type RequestData={leadIds:string[];text:string;requestId?:string};
export function parseSms(b:any):RequestData{
    if(!Array.isArray(b?.leadIds)||b.leadIds.length===0||b.leadIds.length>20||!b.leadIds.every(isObjectId))return problem(400,"Select 1–20 stored CRM leads");
    if(b.test||b.testPhone||b.senderId||b.phone||b.to||b.promptOverride)return problem(409,"Test, prompt and destination/sender overrides require reviewed workflows");
    const text=b.preGeneratedBody??b.text;
    if(typeof text!=="string"||!text.trim()||text.length>260||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f<>]/.test(text))return problem(400,"Reviewed plain text of 1–260 characters required");
    if(b.requestId!==undefined&&(typeof b.requestId!=="string"||! /^[0-9a-f-]{36}$/i.test(b.requestId)))return problem(400,"Invalid request ID");
    return{leadIds:Array.from(new Set<string>(b.leadIds)),text:text.trim()+" Reply STOP to opt out.",requestId:b.requestId};
}
async function target(db:DB,a:MailboxActor,id:string){
    await confirmActor(db,a);
    const lead=await db.crm_Leads.findFirst({where:{id,...leadScope(a)}});
    if(!lead)return problem(404,"Recipient unavailable");
    if(!e164(lead.phone)||lead.opt_out||lead.status==="ARCHIVED"||lead.outreach_status==="UNSUBSCRIBED")return problem(409,"Recipient unavailable or opted out");
    const phone=lead.phone;
    const consent=await db.smsRecipientConsent.findUnique({where:{teamId_leadId_phone:{teamId:a.teamId,leadId:id,phone}}});
    if(!consent||consent.revokedAt||!consent.evidenceRef.trim()||consent.grantedAt>new Date())return problem(409,"Explicit SMS consent required");
    const [stop,ls,cs]=await Promise.all([
        db.smsPhoneSuppression.findUnique({where:{teamId_phone:{teamId:a.teamId,phone}}}),
        db.crm_Leads.count({where:{team_id:a.teamId,phone,OR:[{opt_out:true},{outreach_status:"UNSUBSCRIBED"}]}}),
        db.crm_Contacts.count({where:{team_id:a.teamId,opt_out:true,OR:[{mobile_phone:phone},{office_phone:phone}]}})
    ]);
    if(stop||ls||cs)return problem(409,"Recipient suppressed in this tenant");
    // Same phone shared by multiple records is ambiguous even if the requester selects an ID.
    if(await db.crm_Leads.count({where:{team_id:a.teamId,phone}})!==1)return problem(409,"Ambiguous recipient requires review");
    return {id,phone};
}
type Deps={feature:(a:MailboxActor)=>Promise<boolean>;quota:(a:MailboxActor)=>Promise<boolean>;transport:(b:SmsBinding,to:string,text:string)=>Promise<string|null>;record:(a:MailboxActor)=>Promise<void>};
const defaults:Deps={
    feature:a=>requireFeature(a.teamId,"sms"),
    quota:async a=>(await(await import("@/lib/usage-quota")).checkUsageQuota(a.teamId,a.userId,"sms")).allowed,
    transport:async(b,to,text)=>(await import("@/lib/aws/eum-sms")).sendVerifiedMarketingSms(b.arn,to,text),
    record:async a=>(await import("@/lib/usage-quota")).recordUsage(a.teamId,a.userId,"sms")
};
export async function dispatchSms(a:MailboxActor,r:RequestData,deps:Deps=defaults){
    // Validate entire batch before any external send, including explicit consent.
    const targets=await Promise.all(r.leadIds.map(id=>target(prismadb,a,id)));
    const binding=await configuredSms(prismadb,a);
    if(!binding||!await deps.feature(a))return problem(409,"Verified marketing SMS transport unavailable");
    const results=[];
    for(const t of targets){
        const digest=hash(JSON.stringify([t,r.text,binding.arn]));
        const key=hash(JSON.stringify([a.teamId,a.userId,t.id,r.requestId||digest]));
        const old=await prismadb.smsDispatchAttempt.findUnique({where:{key}});
        if(old){results.push({leadId:t.id,status:old.status==="SENT"&&old.contentHash===digest?"sent":"review",replayed:true});continue;}
        if(!await deps.quota(a))return problem(429,"SMS quota exceeded");
        try{
            await prismadb.$transaction(async(db:DB)=>{
                const current=await target(db,a,t.id),config=await configuredSms(db,a);
                if(current.phone!==t.phone||JSON.stringify(config)!==JSON.stringify(binding))return problem(409,"Recipient or transport changed");
                const dayKey=hash(a.teamId+":"+new Date().toISOString().slice(0,10));
                await db.smsDispatchDay.upsert({where:{key:dayKey},create:{key:dayKey,teamId:a.teamId,count:0},update:{}});
                const day=await db.smsDispatchDay.updateMany({where:{key:dayKey,teamId:a.teamId,count:{lt:binding.dailyLimit}},data:{count:{increment:1}}});
                if(day.count!==1)return problem(429,"Daily SMS attempt limit reached");
                await db.smsDispatchAttempt.create({data:{key,teamId:a.teamId,userId:a.userId,leadId:t.id,recipientHash:hash(t.phone),contentHash:digest}});
            });
        }catch(e:any){if(e?.code==="P2002"||e?.code==="P2034"){results.push({leadId:t.id,status:"review",replayed:true});continue;}throw e;}
        try{
            const current=await target(prismadb,a,t.id),config=await configuredSms(prismadb,a);
            if(current.phone!==t.phone||JSON.stringify(config)!==JSON.stringify(binding)||!await deps.feature(a))throw Error("Authorization changed");
            const receipt=(await deps.transport(binding,t.phone,r.text))?.trim();
            if(!receipt||receipt.length>512)throw Error("Receipt unavailable");
            await prismadb.$transaction(async(db:DB)=>{
                if((await target(db,a,t.id)).phone!==t.phone||JSON.stringify(await configuredSms(db,a))!==JSON.stringify(binding))throw Error("Authorization changed");
                const changed=await db.smsDispatchAttempt.updateMany({where:{key,teamId:a.teamId,userId:a.userId,status:"CLAIMED"},data:{status:"SENT",messageId:receipt}});
                if(changed.count!==1)throw Error("Claim changed");
                await db.crm_Leads.updateMany({where:{id:t.id,...leadScope(a),phone:t.phone},data:{last_sms_id:receipt,sms_status:"SENT",sms_sent_at:new Date()}});
                await db.crm_Lead_Activities.create({data:{lead:t.id,user:a.userId,type:"sms_sent",channel:"SMS",direction:"OUTBOUND",body:r.text,metadata:{messageId:receipt,deliveryKey:key}}});
                await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,action:"SMS_DISPATCH_CONFIRMED",resource:t.id}});
            });
            await deps.record(a).catch(()=>{});
            results.push({leadId:t.id,status:"sent",replayed:false});
        }catch{
            await prismadb.smsDispatchAttempt.updateMany({where:{key,teamId:a.teamId,userId:a.userId,status:"CLAIMED"},data:{status:"REVIEW_REQUIRED"}});
            results.push({leadId:t.id,status:"review",replayed:false});
        }
    }
    return{requested:r.leadIds.length,processed:results.length,sent:results.filter(x=>x.status==="sent").length,errors:results.filter(x=>x.status==="review").length,skipped:0,results};
}
