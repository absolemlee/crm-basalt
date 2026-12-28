import {createHash} from "node:crypto";
import {prismadb} from "@/lib/prisma";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {authorizedLead} from "@/lib/lead-conversion";
import {leadScope,isObjectId} from "@/lib/tenant-policy";
import type {MailboxActor} from "@/lib/mailbox-sync";
import {e164} from "@/lib/sms-dispatch";
import {scopedCall} from "@/lib/voice-event";
import {requireFeature} from "@/lib/require-feature";

const hash=(x:string)=>createHash("sha256").update(x).digest("hex");
const uuid=(x:unknown):x is string=>typeof x==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
export type VoiceBinding={region:string;instanceId:string;flowId:string;sourcePhone:string;dailyLimit:number};
export function trustedVoiceBinding(teamId:string):VoiceBinding|null{
    let map:any;
    try{map=JSON.parse(process.env.UOC_VOICE_TRANSPORT_MAP||"");}catch{return null;}
    if(!map||typeof map!=="object"||Array.isArray(map)||!Object.hasOwn(map,teamId))return null;
    const b=map[teamId];
    if(!b||typeof b.region!=="string"||! /^[a-z]{2}-[a-z]+-\d$/.test(b.region)||!uuid(b.instanceId)||!uuid(b.flowId)||!e164(b.sourcePhone)||!Number.isSafeInteger(b.dailyLimit)||b.dailyLimit<1||b.dailyLimit>1000)return null;
    // Dedicated instance and number per tenant; sharing needs a separately verified authorization model.
    if(Object.values(map).filter((v:any)=>typeof v?.instanceId==="string"&&v.instanceId.toLowerCase()===b.instanceId.toLowerCase()||v?.sourcePhone===b.sourcePhone).length!==1)return null;
    return {region:b.region,instanceId:b.instanceId,flowId:b.flowId,sourcePhone:b.sourcePhone,dailyLimit:b.dailyLimit};
}
type VoiceRequest={leadId:string;phone?:string;requestId?:string};
export function parseVoice(b:any):VoiceRequest{
    if(!isObjectId(b?.leadId))return problem(400,"Stored lead ID required");
    if(b.phone!==undefined&&!e164(b.phone)||b.attributes!==undefined||b.agentId!==undefined||b.instanceId!==undefined||b.test||b.destination!==undefined)return problem(400,"Unverified call override denied");
    if(b.requestId!==undefined&&!uuid(b.requestId))return problem(400,"Invalid request ID");
    return {leadId:b.leadId,phone:b.phone,requestId:b.requestId};
}
async function voiceTarget(db:DB,a:MailboxActor,r:VoiceRequest){
    const lead=await authorizedLead(db,a,r.leadId);
    if(r.phone!==undefined&&r.phone!==lead.phone)return problem(400,"Unverified call destination");
    if(!e164(lead.phone)||lead.opt_out||lead.status==="ARCHIVED"||lead.outreach_status==="UNSUBSCRIBED")return problem(409,"Recipient unavailable or opted out");
    const phone=lead.phone;
    const consent=await db.voiceRecipientConsent.findUnique({where:{teamId_leadId_phone:{teamId:a.teamId,leadId:lead.id,phone}}});
    if(!consent||consent.revokedAt||!consent.evidenceRef.trim()||consent.grantedAt>new Date())return problem(409,"Explicit voice consent required");
    const [stop,smsStop,leads,contacts]=await Promise.all([
        db.voicePhoneSuppression.findUnique({where:{teamId_phone:{teamId:a.teamId,phone}}}),
        db.smsPhoneSuppression.findUnique({where:{teamId_phone:{teamId:a.teamId,phone}}}),
        db.crm_Leads.count({where:{team_id:a.teamId,phone,OR:[{opt_out:true},{outreach_status:"UNSUBSCRIBED"}]}}),
        db.crm_Contacts.count({where:{team_id:a.teamId,opt_out:true,OR:[{mobile_phone:phone},{office_phone:phone}]}})
    ]);
    if(stop||smsStop||leads||contacts||await db.crm_Leads.count({where:{team_id:a.teamId,phone}})!==1)return problem(409,"Recipient suppressed or ambiguous");
    return {id:lead.id,phone};
}
type Deps={feature:(a:MailboxActor)=>Promise<boolean>;quota:(a:MailboxActor)=>Promise<boolean>;start:(binding:VoiceBinding,to:string,key:string,leadId:string,teamId:string)=>Promise<string>;stop:(binding:VoiceBinding,contactId:string)=>Promise<void>};
const defaults:Deps={
    feature:a=>requireFeature(a.teamId,"voice"),
    quota:async a=>(await(await import("@/lib/usage-quota")).checkUsageQuota(a.teamId,a.userId,"voice")).allowed,
    start:async(b,to,key,leadId,teamId)=>(await import("@/lib/aws/connect")).startVerifiedVoice(b,to,key,leadId,teamId),
    stop:async(b,id)=>(await import("@/lib/aws/connect")).stopVerifiedVoice(b,id)
};
export async function dispatchVoice(a:MailboxActor,r:VoiceRequest,deps:Deps=defaults){
    const target=await voiceTarget(prismadb,a,r),binding=trustedVoiceBinding(a.teamId);
    if(!binding||!await deps.feature(a))return problem(409,"Verified voice transport unavailable");
    const bindingHash=hash(JSON.stringify(binding));
    const day=new Date().toISOString().slice(0,10);
    // Request identity is tenant/lead scoped, independent of which authorized member retries.
    const key=hash(JSON.stringify([a.teamId,target.id,r.requestId||day]));
    const phoneHash=hash(target.phone),lockKey=hash(a.teamId+":"+target.phone);
    const existing=await prismadb.voiceDispatchAttempt.findUnique({where:{key}});
    if(existing){
        if(existing.phoneHash!==phoneHash||existing.bindingHash!==bindingHash)return problem(409,"Call identity changed");
        return{status:existing.contactId&&["STARTED","STOPPING","ENDED"].includes(existing.status)?"accepted":"review",replayed:true,contactId:existing.contactId||undefined};
    }
    if(!await deps.quota(a))return problem(429,"Voice quota exceeded");
    try{
        await prismadb.$transaction(async(db:DB)=>{
            const current=await voiceTarget(db,a,r);
            if(current.phone!==target.phone||JSON.stringify(trustedVoiceBinding(a.teamId))!==JSON.stringify(binding))return problem(409,"Recipient or transport changed");
            const dayKey=hash(a.teamId+":"+day);
            await db.voiceDispatchDay.upsert({where:{key:dayKey},create:{key:dayKey,teamId:a.teamId,count:0},update:{}});
            if((await db.voiceDispatchDay.updateMany({where:{key:dayKey,teamId:a.teamId,count:{lt:binding.dailyLimit}},data:{count:{increment:1}}})).count!==1)return problem(429,"Daily call attempt cap");
            await db.voiceCallLock.create({data:{key:lockKey,leadKey:hash(a.teamId+":"+target.id),teamId:a.teamId,attemptKey:key}});
            await db.voiceDispatchAttempt.create({data:{key,teamId:a.teamId,userId:a.userId,leadId:target.id,phoneHash,bindingHash,region:binding.region,instanceId:binding.instanceId}});
        });
    }catch(e:any){if(e?.code==="P2002"||e?.code==="P2034")return{status:"review",replayed:true};throw e;}
    let receipt:string|undefined;
    try{
        if((await voiceTarget(prismadb,a,r)).phone!==target.phone||JSON.stringify(trustedVoiceBinding(a.teamId))!==JSON.stringify(binding)||!await deps.feature(a))throw Error("Authorization changed");
        receipt=await deps.start(binding,target.phone,key,target.id,a.teamId);
        if(!uuid(receipt))throw Error("Provider receipt unavailable");
        await prismadb.$transaction(async(db:DB)=>{
            if((await voiceTarget(db,a,r)).phone!==target.phone||JSON.stringify(trustedVoiceBinding(a.teamId))!==JSON.stringify(binding))throw Error("Authorization changed");
            await db.voiceProviderReceipt.create({data:{key:hash(binding.region+":"+binding.instanceId+":"+receipt),teamId:a.teamId,attemptKey:key}});
            const changed=await db.voiceDispatchAttempt.updateMany({where:{key,teamId:a.teamId,status:"CLAIMED"},data:{contactId:receipt,status:"STARTED"}});
            if(changed.count!==1)throw Error("Claim changed");
            if((await db.crm_Leads.updateMany({where:{id:target.id,...leadScope(a),phone:target.phone},data:{connect_contact_id:receipt,call_status:"INITIATED"}})).count!==1)throw Error("Lead changed");
            await db.crm_Lead_Activities.create({data:{lead:target.id,user:a.userId,type:"call_initiated",direction:"OUTBOUND",channel:"PHONE",metadata:{contactId:receipt,deliveryKey:key}}});
            await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:target.id,action:"VOICE_DISPATCH_ACCEPTED"}});
        });
        return{status:"accepted",replayed:false,contactId:receipt};
    }catch{
        // Retain the lock after any ambiguous outcome. A genuine but not persisted receipt is retained for provider-side reconciliation.
        await prismadb.voiceDispatchAttempt.updateMany({where:{key,teamId:a.teamId,status:"CLAIMED"},data:{status:"REVIEW_REQUIRED",...(uuid(receipt)?{contactId:receipt}:{})}});
        return{status:"review",replayed:false};
    }
}
export async function terminateVoice(a:MailboxActor,contactId:string,deps:Deps=defaults){
    const lead=await scopedCall(prismadb,a,contactId);
    // Never stop a legacy/mutable lead mapping without the durable provider receipt.
    const attempts=await prismadb.voiceDispatchAttempt.findMany({where:{teamId:a.teamId,leadId:lead.id,contactId},take:2});
    const attempt=attempts[0],binding=trustedVoiceBinding(a.teamId);
    if(!binding||attempts.length!==1||!uuid(contactId)||attempt.bindingHash!==hash(JSON.stringify(binding))||attempt.instanceId!==binding.instanceId||attempt.region!==binding.region)return problem(409,"Verified call receipt and transport required");
    if(!await prismadb.voiceProviderReceipt.findFirst({where:{key:hash(binding.region+":"+binding.instanceId+":"+contactId),teamId:a.teamId,attemptKey:attempt.key}}))return problem(409,"Provider receipt requires review");
    if(attempt.status==="ENDED")return{status:"ended",replayed:true};
    if(attempt.status!=="STARTED")return{status:"review",replayed:true};
    const claimed=await prismadb.$transaction(async(db:DB)=>{
        await scopedCall(db,a,contactId);
        return (await db.voiceDispatchAttempt.updateMany({where:{id:attempt.id,teamId:a.teamId,status:"STARTED",contactId},data:{status:"STOPPING"}})).count===1;
    });
    if(!claimed)return{status:"review",replayed:true};
    try{
        await scopedCall(prismadb,a,contactId);
        if(JSON.stringify(trustedVoiceBinding(a.teamId))!==JSON.stringify(binding))throw Error("Transport changed");
        await deps.stop(binding,contactId);
        await prismadb.$transaction(async(db:DB)=>{
            await confirmActor(db,a);
            const current=await db.voiceDispatchAttempt.findFirst({where:{id:attempt.id,teamId:a.teamId,contactId}});
            if(current?.status==="ENDED")return;
            if((await db.voiceDispatchAttempt.updateMany({where:{id:attempt.id,teamId:a.teamId,contactId,status:"STOPPING"},data:{status:"ENDED"}})).count!==1)throw Error("Stop claim changed");
            await db.crm_Leads.updateMany({where:{id:lead.id,...leadScope(a),connect_contact_id:contactId},data:{call_status:"ENDED"}});
            await db.voiceCallLock.deleteMany({where:{teamId:a.teamId,attemptKey:attempt.key}});
            await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:lead.id,action:"VOICE_STOP_ACCEPTED"}});
        });
        return{status:"ended",replayed:false};
    }catch{
        await prismadb.voiceDispatchAttempt.updateMany({where:{id:attempt.id,teamId:a.teamId,status:"STOPPING"},data:{status:"STOP_REVIEW_REQUIRED"}});
        return{status:"review",replayed:false};
    }
}
