// Internal BasaltECHO event contract; no unsigned, global or caller-ID-only authority.
import { createHmac, createHash, timingSafeEqual } from "node:crypto";
import { prismadb } from "@/lib/prisma";
import { isObjectId, leadScope } from "@/lib/tenant-policy";
import { resolveMailboxActor, type MailboxActor } from "@/lib/mailbox-sync";
import { confirmActor, problem, type DB } from "@/lib/campaign-policy";

export class VoiceEventError extends Error {
    constructor(public status:number){super("Voice event rejected");}
}
export const validCallId=(x:unknown):x is string=>typeof x==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
type VoiceEvent={teamId:string;leadId:string;callId:string;eventKey:string;type:"call_connected"|"call_ended"|"schedule_review";ts:number;durationSec?:number;meetingRequest?:{datetime:string;timezone:string}};
export async function verifyVoiceEvent(req:Request):Promise<VoiceEvent>{
    // Distinct per-tenant 256-bit secrets stored only in the server environment.
    const teamId=req.headers.get("x-uoc-voice-tenant");
    if(!isObjectId(teamId))throw new VoiceEventError(403);
    let config:Record<string,unknown>;
    try{config=JSON.parse(process.env.UOC_VOICE_WEBHOOK_KEYS||"");}catch{throw new VoiceEventError(503);}
    if(!config||typeof config!=="object"||Array.isArray(config))throw new VoiceEventError(503);
    const secret=Object.hasOwn(config,teamId)?config[teamId]:null;
    if(typeof secret!=="string"||! /^[0-9a-f]{64}$/i.test(secret))throw new VoiceEventError(403);
    // Reused tenant keys would remove the tenant isolation property.
    if(Object.values(config).filter(v=>typeof v==="string"&&v.toLowerCase()===secret.toLowerCase()).length!==1)throw new VoiceEventError(503);
    const signature=req.headers.get("x-basaltecho-signature");
    if(!signature||! /^[0-9a-f]{64}$/i.test(signature))throw new VoiceEventError(401);
    if(!req.body)throw new VoiceEventError(400);
    const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
    try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>32768){await reader.cancel();throw new VoiceEventError(413);}chunks.push(value);}}finally{reader.releaseLock();}
    const raw=Buffer.concat(chunks);
    const expected=createHmac("sha256",Buffer.from(secret,"hex")).update(teamId+"\n").update(raw).digest();
    if(!timingSafeEqual(expected,Buffer.from(signature,"hex")))throw new VoiceEventError(401);
    let b:any;
    try{b=JSON.parse(raw.toString("utf8"));}catch{throw new VoiceEventError(400);}
    if(!b||typeof b!=="object"||Array.isArray(b)||!isObjectId(b.leadId)||!validCallId(b.callId)||!validCallId(b.eventId)||
        !Number.isSafeInteger(b.ts)||b.ts<Date.now()-24*3600000||b.ts>Date.now()+300000)throw new VoiceEventError(400);
    const type=b.type==="tool_call"&&b.name==="schedule_meeting"?"schedule_review":b.type;
    if(!["call_connected","call_ended","schedule_review"].includes(type))throw new VoiceEventError(400);
    if(b.durationSec!==undefined&&(!Number.isSafeInteger(b.durationSec)||b.durationSec<0||b.durationSec>86400))throw new VoiceEventError(400);
    let meetingRequest:VoiceEvent["meetingRequest"];
    if(type==="schedule_review"){
        const args=b.args;
        if(!args||typeof args.datetime!=="string"||args.datetime.length>64||!Number.isFinite(Date.parse(args.datetime))||
            typeof args.timezone!=="string"||args.timezone.length>100)throw new VoiceEventError(400);
        try{new Intl.DateTimeFormat("en",{timeZone:args.timezone});}catch{throw new VoiceEventError(400);}
        meetingRequest={datetime:args.datetime,timezone:args.timezone};
    }
    const eventKey=createHash("sha256").update("VOICE\n"+teamId+"\n"+b.eventId).digest("hex");
    return{teamId,leadId:b.leadId,callId:b.callId,eventKey,type,ts:b.ts,...(meetingRequest?{meetingRequest}:{}),...(b.durationSec===undefined?{}:{durationSec:b.durationSec})};
}
export async function handleVoiceEvent(event:VoiceEvent){
    try{
        return await prismadb.$transaction(async(db:DB)=>{
            const team=await db.team.findFirst({where:{id:event.teamId,status:"ACTIVE"},select:{id:true}});
            if(!team)throw new VoiceEventError(403);
            const leads=await db.crm_Leads.findMany({where:{team_id:event.teamId,connect_contact_id:event.callId},take:2});
            const lead=leads[0];
            if(leads.length!==1||lead.id!==event.leadId||!lead.assigned_to)throw new VoiceEventError(404);
            const owner=await resolveMailboxActor(lead.assigned_to,db);
            if(!owner||owner.teamId!==event.teamId)throw new VoiceEventError(403);
            await db.inboundWebhookReceipt.create({data:{eventKey:event.eventKey,teamId:event.teamId,kind:"voice"}});
            // A later connected event cannot regress an ended call; no unverified pipeline changes.
            const next=event.type==="call_connected"&&lead.call_status==="INITIATED"?"CONNECTED":
                event.type==="call_ended"&&["INITIATED","CONNECTED"].includes(lead.call_status||"")?"ENDED":null;
            if(next){
                const changed=await db.crm_Leads.updateMany({where:{id:lead.id,team_id:event.teamId,connect_contact_id:event.callId,call_status:lead.call_status},data:{call_status:next}});
                if(changed.count!==1)throw new VoiceEventError(409);
            }
            if(event.type==="call_ended"){
                const attempts=await db.voiceDispatchAttempt.findMany({where:{teamId:event.teamId,leadId:lead.id,contactId:event.callId},take:2});
                if(attempts.length>1)throw new VoiceEventError(409);
                if(attempts.length===1){
                    const attempt=attempts[0];
                    const changed=await db.voiceDispatchAttempt.updateMany({where:{id:attempt.id,teamId:event.teamId,contactId:event.callId,status:{in:["STARTED","STOPPING","STOP_REVIEW_REQUIRED"]}},data:{status:"ENDED"}});
                    if(changed.count===1||attempt.status==="ENDED")await db.voiceCallLock.deleteMany({where:{teamId:event.teamId,attemptKey:attempt.key}});
                }
            }
            await db.crm_Lead_Activities.create({data:{lead:lead.id,user:owner.userId,type:event.type==="schedule_review"?"agent_schedule_review":event.type,
                metadata:{callId:event.callId,eventKey:event.eventKey,ts:event.ts,...(event.durationSec===undefined?{}:{durationSec:event.durationSec}),requiresReview:event.type==="schedule_review",...(event.meetingRequest?{meetingRequest:event.meetingRequest}:{})}}});
            await db.systemActivity.create({data:{team_id:event.teamId,action:"VOICE_EVENT_RECORDED",resource:lead.id,details:event.eventKey}});
            return{applied:!!next,duplicate:false,requiresReview:event.type==="schedule_review"};
        });
    }catch(e:any){
        if(e?.code==="P2002"&&await prismadb.inboundWebhookReceipt.findUnique({where:{eventKey:event.eventKey}}))return{applied:false,duplicate:true};
        throw e;
    }
}
export async function scopedCall(db:DB,actor:MailboxActor,callId:unknown){
    await confirmActor(db,actor);
    if(!validCallId(callId))return problem(400,"Invalid call ID");
    // Check tenant-wide uniqueness before narrowing the actor's scope.
    const matches=await db.crm_Leads.findMany({where:{team_id:actor.teamId,connect_contact_id:callId},select:{id:true},take:2});
    if(matches.length!==1)return problem(404,"Call not found");
    const lead=await db.crm_Leads.findFirst({where:{id:matches[0].id,...leadScope(actor),connect_contact_id:callId},select:{id:true,call_status:true}});
    if(!lead)return problem(404,"Call not found");
    return lead;
}
