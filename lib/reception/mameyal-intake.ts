import "server-only";
import { createHash, createHmac, timingSafeEqual, randomUUID } from "node:crypto";
import { z } from "zod";
import { prismadb } from "@/lib/prisma";
import { normalizedTeamRole } from "@/lib/tenant-policy";
import { auditEvent } from "@/lib/agents/uoc-audit";

const SOURCE = "appgprj_6b2fc93fc42481918abb3a08a585df4f";
const labels = {news:"Noticias y anuncios", market:"Clasificados", event:"Eventos", service:"Servicios y ayuda", business:"Servicios para negocios", communications:"Comunicaciones", human:"Atención humana"} as const;
const envelope = z.object({
  version:z.literal(1), source_id:z.literal(SOURCE), request_id:z.string().uuid(),
  subject_ref:z.string().regex(/^[a-f0-9]{64}$/),
  route:z.enum(["news","market","event","service","business","communications","human"]),
  context:z.enum(["general","noticias","clasificados","eventos","servicios"]),
  body:z.string().min(1).max(12000).refine(s=>s.trim().length>0),
  approved_at:z.string().datetime(), confirmed:z.literal(true)
}).strict();
type Result = {status:number;body:Record<string,unknown>};
const result=(status:number,body:Record<string,unknown>):Result=>({status,body});
const deny=()=>result(403,{error:"Denied"});
const unavailable=()=>result(503,{error:"Reception intake unavailable; retry the same request."});
const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
const boundedBody=async(req:Request)=>{
  const reader=req.body?.getReader();
  if(!reader)throw Error("Empty body");
  const chunks:Uint8Array[]=[];let size=0;
  try {
    for(;;){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;if(size>65536){await reader.cancel();throw Error("Too large");}chunks.push(next.value);}
  } finally {reader.releaseLock();}
  return new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks));
};

export async function receiveMameyal(req:Request):Promise<Result>{
  const keyId=process.env.UOC_MAMEYAL_CRM_KEY_ID, key=process.env.UOC_MAMEYAL_CRM_KEY;
  if(!keyId||!key||!/^[-a-zA-Z0-9_]{1,64}$/.test(keyId)||! /^[a-f0-9]{64}$/.test(key))return unavailable();
  if(req.headers.has("cookie")||req.headers.has("origin"))return deny();
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers.get("content-type")||""))return result(415,{error:"JSON required"});
  const ts=req.headers.get("x-uoc-timestamp")||"", sig=req.headers.get("x-uoc-signature")||"";
  const now=new Date();
  if(req.headers.get("x-uoc-key-id")!==keyId||!/^\d{10}$/.test(ts)||Math.abs(Math.floor(now.getTime()/1000)-Number(ts))>300||! /^[a-f0-9]{64}$/.test(sig))return deny();
  let raw:string;
  try{raw=await boundedBody(req);}catch{return result(400,{error:"Invalid request"});}
  const wanted=createHmac("sha256",Buffer.from(key,"hex")).update(["mameyal.crm.v1",keyId,ts,raw].join("\n")).digest();
  if(!timingSafeEqual(wanted,Buffer.from(sig,"hex")))return deny();
  let input:z.infer<typeof envelope>;
  try{input=envelope.parse(JSON.parse(raw));}catch{return result(400,{error:"Invalid intake envelope"});}
  const approved=new Date(input.approved_at);
  // Expiration of the signature limits replay; the immutable receipt makes
  // legitimate retries safe even after a prolonged outage.
  if(!Number.isFinite(approved.getTime())||approved.getTime()>now.getTime()+60000)return result(400,{error:"Invalid approval time"});
  const payload_hash=digest(JSON.stringify(input));
  const caseRef="MR-"+digest(JSON.stringify([input.source_id,input.request_id])).slice(0,24).toUpperCase();
  const receiptResult=(code:number)=>result(code,{request_id:input.request_id,case_ref:caseRef,status:"received"});
  try {
    return await prismadb.$transaction(async(tx:any):Promise<Result>=>{
      const b=await tx.uocReceptionBinding.findUnique({where:{key_id:keyId}});
      if(!b||b.source_id!==SOURCE)return deny();
      const audit=async(decision:string,resource_id=b.id)=>{
        await tx.uocAgentAudit.create({data:auditEvent({agent_id:b.agent_id,actor_id:b.owner_id,team_id:b.team_id,resource_id,capability:"reception.case.intake",version:1,decision,correlation_id:correlation,at:now,operation:"intake",request_id:input.request_id})});
      };
      const correlation=randomUUID();
      const reject=async(status=403)=>{await audit("DENIED");return status===409?result(409,{error:"Receipt conflict"}):deny();};
      if(b.status!=="ACTIVE"||b.expires_at<=now)return reject();
      const team=await tx.team.findFirst({where:{id:b.team_id,status:"ACTIVE"},select:{id:true}});
      const owner=await tx.users.findFirst({where:{id:b.owner_id,team_id:b.team_id,userStatus:"ACTIVE",mustChangePassword:false,termsAccepted:true},select:{id:true,team_role:true}});
      if(!team||!owner||!["OWNER","ADMIN","SUPER_ADMIN","MEMBER"].includes(normalizedTeamRole(owner)))return reject();
      const agent=await tx.uocAgent.findFirst({where:{id:b.agent_id,home_team_id:b.team_id,owner_id:b.owner_id,kind:"RECEPTION",status:"ACTIVE",revision:b.agent_revision},select:{id:true}});
      if(!agent)return reject();
      const prior=await tx.uocReceptionReceipt.findUnique({where:{source_id_request_id:{source_id:SOURCE,request_id:input.request_id}}});
      if(prior&&(prior.team_id!==b.team_id||prior.agent_id!==b.agent_id||prior.payload_hash!==payload_hash||prior.case_ref!==caseRef))return reject(409);
      // Write the binding and agent fence in the same transaction as intake.
      // Lifecycle changes/revocations that contend with this operation abort it.
      const fenced=await tx.uocReceptionBinding.updateMany({where:{id:b.id,key_id:keyId,source_id:SOURCE,team_id:b.team_id,agent_id:b.agent_id,owner_id:b.owner_id,agent_revision:b.agent_revision,status:"ACTIVE",expires_at:{gt:now}},data:{fence:{increment:1}}});
      const agentFenced=await tx.uocAgent.updateMany({where:{id:agent.id,home_team_id:b.team_id,owner_id:b.owner_id,kind:"RECEPTION",status:"ACTIVE",revision:b.agent_revision},data:{fence:{increment:1}}});
      if(fenced.count!==1||agentFenced.count!==1)throw Error("Intake authorization changed");
      if(prior){
        const exists=await tx.crm_Cases.findFirst({where:{id:prior.case_id,case_number:caseRef,team_id:b.team_id},select:{id:true}});
        if(!exists)return reject(409);
        return receiptResult(200);
      }
      const created=await tx.crm_Cases.create({data:{
        case_number:caseRef,subject:"Mameyal · "+labels[input.route],
        description:input.body,status:"NEW",priority:"MEDIUM",origin:"WEB",
        reason:"Mameyal reception intake",tags:["mameyal","reception",input.route],
        team_id:b.team_id,createdBy:b.owner_id,updatedBy:b.owner_id,assigned_to:b.owner_id
      },select:{id:true}});
      const receipt=await tx.uocReceptionReceipt.create({data:{source_id:SOURCE,request_id:input.request_id,subject_ref:input.subject_ref,payload_hash,route:input.route,context:input.context,approved_at:approved,team_id:b.team_id,agent_id:b.agent_id,case_id:created.id,case_ref:caseRef}});
      await tx.uocInteraction.create({data:{team_id:b.team_id,agent_id:b.agent_id,channel:"WEB",direction:"INBOUND",source_kind:"MAMEYAL_RECEPTION",source_record_id:receipt.id,case_id:created.id,occurred_at:approved}});
      await audit("AUTHORIZED",created.id);await audit("SUCCEEDED",created.id);
      return receiptResult(201);
    });
  } catch {
    // A write conflict, unavailable database, or uncommitted transaction must
    // never imply successful delivery. Retry with the original request ID.
    return unavailable();
  }
}
