import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { prismadb } from "@/lib/prisma";
import { isTenantManager, normalizedTeamRole } from "@/lib/tenant-policy";
import { identityRecord, identityTransition } from "./uoc-identity";
import { resolveCapability } from "./uoc-registry";
import { authorizeSyntheticCapability } from "./uoc-capability-policy";
import { auditEvent } from "./uoc-audit";

const id = z.string().regex(/^[a-f0-9]{24}$/);
const kind = z.enum(["PERSONAL", "RECEPTION", "SPECIALIST"]);
const cap = z.string().regex(/^[a-z][a-z0-9.]{0,79}$/);
const version = z.number().int().min(1).max(10000);
const requestId = z.string().uuid();
const invocation = { agent_id: id, resource_id: id, capability: cap, version, request_id: requestId, input: z.unknown() };
export const agentCommand = z.discriminatedUnion("op", [
  z.object({op:z.literal("create"),kind}).strict(),
  z.object({op:z.literal("transition"),agent_id:id,status:z.enum(["ACTIVE","DISABLED","REVOKED"])}).strict(),
  z.object({op:z.literal("grant"),agent_id:id,actor_id:id,resource_id:id,capability:cap,version,ttl_seconds:z.number().int().min(1).max(86400)}).strict(),
  z.object({op:z.literal("revoke"),agent_id:id,grant_id:id}).strict(),
  z.object({op:z.literal("invoke"),...invocation}).strict(),
  z.object({op:z.literal("propose"),...invocation}).strict(),
  z.object({op:z.literal("approve"),...invocation,actor_id:id}).strict(),
]);
type Command = z.infer<typeof agentCommand>;
type Context = {userId:string;teamId:string};
type Result = {status:number; body:Record<string, unknown>};
const response = (status:number, body:Record<string,unknown>):Result => ({status,body});
const denied = () => response(403,{error:"Denied"});
const conflict = () => response(409,{error:"Conflict or already consumed"});
const recordFields = {id:true,owner_id:true,home_team_id:true,kind:true,status:true,revision:true} as const;
const grantFields = {agent_id:true,actor_id:true,team_id:true,capability:true,version:true,resource_id:true,expires_at:true,revoked_at:true,agent_revision:true} as const;
const hash = (input:unknown) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const userSelect = {id:true,team_id:true,team_role:true,userStatus:true,mustChangePassword:true,is_admin:true,is_account_admin:true} as const;
async function activeMember(tx:any, userId:string, teamId:string) {
  const user=await tx.users.findFirst({where:{id:userId,team_id:teamId,userStatus:"ACTIVE",mustChangePassword:false},select:userSelect});
  if (!user || normalizedTeamRole(user)==="VIEWER") return null;
  const team=await tx.team.findFirst({where:{id:teamId,status:"ACTIVE"},select:{id:true}});
  return team ? user : null;
}
async function resourceAuthorized(tx:any, user:any, teamId:string, resourceId:string) {
  if (!user) return false;
  const lead=await tx.crm_Leads.findFirst({where:{id:resourceId,team_id:teamId,...(isTenantManager(user)?{}:{assigned_to:user.id})},select:{id:true}});
  return !!lead;
}
function invocationKey(ctx:Context, agentId:string, request:string) {
  return hash([ctx.teamId,ctx.userId,agentId,request]);
}
function binding(ctx:Context, cmd:Extract<Command,{op:"invoke"|"propose"|"approve"}>, revision:number, input:unknown) {
  return hash([ctx.teamId,ctx.userId,cmd.agent_id,cmd.resource_id,cmd.capability,cmd.version,cmd.request_id,revision,input]);
}

// All successful mutation/authorization metadata is committed in the same
// transaction as its receipt. No model output or arbitrary payload is logged.
// Public callers never supply Context; the authenticated route resolves it.
export async function runAgentCommand(ctx:Context, cmd:Command):Promise<Result> {
  id.parse(ctx.userId); id.parse(ctx.teamId);
  const correlation_id=randomUUID();
  const at=new Date();
  const meta={agent_id:"agent_id" in cmd?cmd.agent_id:ctx.teamId,actor_id:ctx.userId,team_id:ctx.teamId,
    resource_id:"resource_id" in cmd?cmd.resource_id:ctx.teamId,
    capability:"capability" in cmd?cmd.capability:"identity."+cmd.op,
    version:"version" in cmd?cmd.version:1,correlation_id,at,operation:cmd.op,
    ...("actor_id" in cmd?{subject_id:cmd.actor_id}:{}),...("request_id" in cmd?{request_id:cmd.request_id}:{}),...("grant_id" in cmd?{grant_id:cmd.grant_id}:{})};
  const audit=async(tx:any, decision:string, agentId=meta.agent_id, grantId?:string)=>{
    await tx.uocAgentAudit.create({data:auditEvent({...meta,agent_id:agentId,decision,...(grantId?{grant_id:grantId}:{})})});
  };
  try {
    return await prismadb.$transaction(async(tx:any):Promise<Result>=>{
      const reject=async(status=403)=>{await audit(tx,"DENIED");return status===409?conflict():denied();};
      const actor=await activeMember(tx,ctx.userId,ctx.teamId);
      if(!actor) return reject();
      if(cmd.op==="create"){
        const agent=await tx.uocAgent.create({data:{owner_id:ctx.userId,home_team_id:ctx.teamId,kind:cmd.kind},select:recordFields});
        await audit(tx,"AUTHORIZED",agent.id);
        await audit(tx,"SUCCEEDED",agent.id);
        return response(201,{agent});
      }
      const found=await tx.uocAgent.findFirst({where:{id:cmd.agent_id,home_team_id:ctx.teamId},select:recordFields});
      if(!found) return reject();
      const a=identityRecord.parse(found);
      // A disabled owner or tenant cannot leave a functioning delegated agent.
      if(!await activeMember(tx,a.owner_id,ctx.teamId)) return reject();
      if (cmd.op==="transition") {
        if(a.owner_id!==ctx.userId) return reject();
        let update:ReturnType<typeof identityTransition>;
        try { update=identityTransition(a,ctx.userId,cmd.status,true); } catch { return reject(); }
        const changed=await tx.uocAgent.updateMany(update);
        if(changed.count!==1) return reject(409);
        await audit(tx,"AUTHORIZED"); await audit(tx,"SUCCEEDED");
        return response(200,{agent:{...a,status:cmd.status,revision:a.revision+1}});
      }
      if(a.status!=="ACTIVE") return reject();
      // Serialize delegation/invocation against lifecycle changes and grant
      // revocation. A Mongo write conflict rolls back the entire operation.
      const fence=async()=>{const changed=await tx.uocAgent.updateMany({where:{id:a.id,home_team_id:ctx.teamId,revision:a.revision,status:"ACTIVE"},data:{fence:{increment:1}}});
        if(changed.count!==1)throw Error("Agent changed");};
      if(cmd.op==="grant"){
        if(a.owner_id!==ctx.userId) return reject();
        const delegate=await activeMember(tx,cmd.actor_id,ctx.teamId);
        try {resolveCapability(cmd.capability,cmd.version);} catch {return reject();}
        if(!await resourceAuthorized(tx,actor,ctx.teamId,cmd.resource_id) || !await resourceAuthorized(tx,delegate,ctx.teamId,cmd.resource_id)) return reject();
        await fence();
        const grant=await tx.uocAgentGrant.create({data:{agent_id:a.id,actor_id:cmd.actor_id,team_id:ctx.teamId,capability:cmd.capability,version:cmd.version,resource_id:cmd.resource_id,expires_at:new Date(at.getTime()+cmd.ttl_seconds*1000),revoked_at:null,agent_revision:a.revision},select:{id:true,expires_at:true}});
        await audit(tx,"AUTHORIZED",a.id,grant.id); await audit(tx,"SUCCEEDED",a.id,grant.id);
        return response(201,{grant});
      }
      if(cmd.op==="revoke"){
        if(a.owner_id!==ctx.userId) return reject();
        const prior=await tx.uocAgentGrant.findFirst({where:{id:cmd.grant_id,agent_id:a.id,team_id:ctx.teamId,revoked_at:null},select:{id:true}});
        if(!prior)return reject();
        await fence();
        const revoked=await tx.uocAgentGrant.updateMany({where:{id:cmd.grant_id,agent_id:a.id,team_id:ctx.teamId,revoked_at:null},data:{revoked_at:at}});
        if(revoked.count!==1)throw Error("Grant changed");
        await audit(tx,"AUTHORIZED");await audit(tx,"SUCCEEDED");
        return response(200,{revoked:true});
      }
      let capability:ReturnType<typeof resolveCapability>;
      try {capability=resolveCapability(cmd.capability,cmd.version);} catch {return reject();}
      const principal=cmd.op==="approve"?{teamId:ctx.teamId,userId:cmd.actor_id}:ctx;
      const caller=cmd.op==="approve"?await activeMember(tx,principal.userId,ctx.teamId):actor;
      if(cmd.op==="approve" && (!isTenantManager(actor)||ctx.userId===principal.userId||!await resourceAuthorized(tx,actor,ctx.teamId,cmd.resource_id)))return reject();
      const resourceAllowed=await resourceAuthorized(tx,caller,ctx.teamId,cmd.resource_id);
      const grants=await tx.uocAgentGrant.findMany({where:{agent_id:a.id,actor_id:principal.userId,team_id:ctx.teamId,resource_id:cmd.resource_id,capability:cmd.capability,version:cmd.version,agent_revision:a.revision,revoked_at:null,expires_at:{gt:at}},select:grantFields});
      let input:ReturnType<typeof authorizeSyntheticCapability>;
      try {
        input=authorizeSyntheticCapability({actor_id:principal.userId,team_id:ctx.teamId,agent_id:a.id,resource_id:cmd.resource_id,capability:cmd.capability,version:cmd.version,input:cmd.input},a,grants,resourceAllowed,at);
      } catch {return reject();}
      const key=invocationKey(principal,a.id,cmd.request_id), digest=binding(principal,cmd,a.revision,input);
      const existing=await tx.uocAgentInvocation.findUnique({where:{key}});
      if(cmd.op==="propose"){
        if(capability.approval!=="HUMAN"||existing)return reject(409);
        await fence();
        await tx.uocAgentInvocation.create({data:{key,binding:digest,agent_id:a.id,actor_id:ctx.userId,team_id:ctx.teamId,status:"PENDING",expires_at:new Date(at.getTime()+300000)}});
        await audit(tx,"AUTHORIZED");
        return response(202,{status:"PENDING",request_id:cmd.request_id});
      }
      if(cmd.op==="approve"){
        if(capability.approval!=="HUMAN"||!existing||existing.binding!==digest||existing.status!=="PENDING"||existing.expires_at<=at)return reject();
        await fence();
        const claim=await tx.uocAgentInvocation.updateMany({where:{key,binding:digest,status:"PENDING",expires_at:{gt:at}},data:{status:"APPROVED"}});
        if(claim.count!==1)throw Error("Invocation changed");
        await audit(tx,"APPROVED");
        return response(200,{status:"APPROVED"});
      }
      if(capability.approval==="HUMAN"){
        if(!existing||existing.binding!==digest||existing.status!=="APPROVED"||existing.expires_at<=at)return reject();
        await fence();
        const claim=await tx.uocAgentInvocation.updateMany({where:{key,binding:digest,status:"APPROVED",expires_at:{gt:at}},data:{status:"STARTED"}});
        if(claim.count!==1)throw Error("Invocation changed");
      } else {
        if(existing)return reject(409);
        await fence();
        await tx.uocAgentInvocation.create({data:{key,binding:digest,agent_id:a.id,actor_id:ctx.userId,team_id:ctx.teamId,status:"STARTED",expires_at:new Date(at.getTime()+300000)}});
      }
      await audit(tx,"AUTHORIZED"); await audit(tx,"STARTED");
      // Only registered pure functions run here. Never dispatch external effects
      // inside a transaction or trust model-provided execution status.
      const output=capability.output.parse(input);
      const completed=await tx.uocAgentInvocation.updateMany({where:{key,binding:digest,status:"STARTED"},data:{status:"SUCCEEDED"}});
      if(completed.count!==1)throw Error("Receipt claim lost");
      await audit(tx,"SUCCEEDED");
      return response(200,{output,status:"SUCCEEDED",correlation_id});
    });
  } catch(error:any) {
    // A rolled-back transaction cannot report success. Persist a redacted
    // failure event separately; if storage is unavailable, fail closed.
    try { await audit(prismadb,"FAILED"); } catch { return response(503,{error:"Audit unavailable"}); }
    return ["P2034","P2002"].includes(error?.code)?conflict():response(503,{error:"Execution unavailable"});
  }
}
