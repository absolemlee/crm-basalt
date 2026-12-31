import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prismadb as db } from "../../lib/prisma";
import { agentCommand, runAgentCommand } from "../../lib/agents/uoc-runtime";
import { interactionGovernanceVisible, interactionRetentionDays } from "../../lib/interactions/governance";
import { suppressCaseInteraction, reviewReceptionReconciliation } from "../../lib/interactions/governance-service";

const SOURCE="appgprj_6b2fc93fc42481918abb3a08a585df4f";
const cap="conversation.metadata.read";
const context=(u:any)=>({userId:u.id,teamId:u.team_id});
async function expect(actor:any, raw:unknown, status:number){
  const r=await runAgentCommand(context(actor),agentCommand.parse(raw));
  assert.equal(r.status,status,JSON.stringify(r.body));
  return r.body;
}

async function main(){
  assert.equal(process.env.DATABASE_URL,"mongodb://mongo:27017/uoc_dev?replicaSet=uocdev");
  assert.equal(process.env.UOC_INTERACTION_RETENTION_DAYS,"30");
  const now=new Date();
  assert.equal(interactionRetentionDays("30"),30);
  for(const invalid of ["","0","-1","366","foo"," 30","2.5"])assert.equal(interactionRetentionDays(invalid),null);
  assert.ok(interactionGovernanceVisible({occurred_at:now},now,"30"));
  assert.ok(!interactionGovernanceVisible({occurred_at:new Date(now.getTime()+1)},now,"30"));
  assert.ok(!interactionGovernanceVisible({occurred_at:new Date(now.getTime()-30*86400000)},now,"30"));
  assert.ok(!interactionGovernanceVisible({occurred_at:now,redacted_at:now},now,"30"));
  assert.ok(!interactionGovernanceVisible({occurred_at:now,consent_revoked_at:now},now,"30"));
  assert.ok(!interactionGovernanceVisible({occurred_at:now},now,""));

  const team=await db.team.create({data:{name:"Governance fixture",slug:"governance-"+randomUUID()}});
  const otherTeam=await db.team.create({data:{name:"Other fixture",slug:"governance-"+randomUUID()}});
  async function user(teamId:string,role:string){
    return db.users.create({data:{email:randomUUID()+"@example.invalid",name:"Synthetic",team_id:teamId,team_role:role,userStatus:"ACTIVE",termsAccepted:true}});
  }
  const [owner,delegate,foreign]=await Promise.all([user(team.id,"ADMIN"),user(team.id,"MEMBER"),user(otherTeam.id,"ADMIN")]);
  const c=await db.crm_Cases.create({data:{case_number:"GOV-"+randomUUID(),subject:"Synthetic",description:"PRIVATE-CASE",team_id:team.id,createdBy:owner.id,assigned_to:delegate.id}});
  const agent=(await expect(owner,{op:"create",kind:"RECEPTION"},201)).agent as {id:string};
  await expect(owner,{op:"transition",agent_id:agent.id,status:"ACTIVE"},200);
  async function receipt(at:Date,index=true){
    const r=await db.uocReceptionReceipt.create({data:{source_id:SOURCE,request_id:randomUUID(),subject_ref:"a".repeat(64),payload_hash:"b".repeat(64),route:"human",context:"general",approved_at:at,team_id:team.id,agent_id:agent.id,case_id:c.id,case_ref:c.case_number}});
    const data={team_id:team.id,agent_id:agent.id,channel:"WEB",direction:"INBOUND",source_kind:"MAMEYAL_RECEPTION",source_record_id:r.id,case_id:c.id,occurred_at:at};
    const event=index?await db.uocInteraction.create({data}):null;
    return {r,event,data};
  }
  const current=await receipt(new Date(now.getTime()-1000));
  await receipt(new Date(now.getTime()-31*86400000)); // outside policy
  const redact=await receipt(new Date(now.getTime()-2000));
  const consent=await receipt(new Date(now.getTime()-3000));
  const deleted=await receipt(new Date(now.getTime()-4000));
  assert.ok(redact.event);assert.ok(consent.event);
  await db.uocReceptionReceipt.delete({where:{id:deleted.r.id}});
  await receipt(new Date(now.getTime()-5000),false); // legacy receipt without projection
  assert.equal((await suppressCaseInteraction(context(delegate),c.id,redact.event.id,"REDACT")).status,403);
  assert.equal((await suppressCaseInteraction(context(foreign),c.id,redact.event.id,"REDACT")).status,403);
  assert.deepEqual(await suppressCaseInteraction(context(owner),c.id,redact.event.id,"REDACT"),{status:200,changed:true});
  assert.deepEqual(await suppressCaseInteraction(context(owner),c.id,redact.event.id,"REDACT"),{status:200,changed:false});
  assert.deepEqual(await suppressCaseInteraction(context(owner),c.id,consent.event.id,"REVOKE_CONSENT"),{status:200,changed:true});
  await assert.rejects(db.uocInteraction.create({data:redact.data}),(e:any)=>e.code==="P2002");
  assert.deepEqual(await reviewReceptionReconciliation(context(owner),c.id),{status:200,reviewed:5,missing:1,truncated:false});
  assert.equal((await reviewReceptionReconciliation(context(delegate),c.id)).status,403);
  assert.equal((await reviewReceptionReconciliation(context(foreign),c.id)).status,403);

  const grant={op:"grant",agent_id:agent.id,actor_id:delegate.id,resource_id:c.id,capability:cap,version:1,ttl_seconds:3600};
  const invoke={op:"invoke",agent_id:agent.id,resource_id:c.id,capability:cap,version:1,request_id:randomUUID(),input:{limit:10}};
  await expect(delegate,invoke,403);
  await expect(owner,{...grant,actor_id:foreign.id},403);
  const g=(await expect(owner,grant,201)).grant as {id:string};
  await expect(foreign,invoke,403);
  await expect(delegate,{...invoke,input:{limit:21}},403);
  await expect(delegate,{...invoke,input:{limit:10,case_id:c.id}},403);
  const r=await expect(delegate,invoke,200);
  assert.deepEqual(r.output,{items:[{channel:"WEB",direction:"INBOUND",source_kind:"MAMEYAL_RECEPTION",occurred_at:current.r.approved_at.toISOString()}]});
  await expect(delegate,invoke,409);
  // Remove the live source: prior grants and success receipts cannot reveal stale metadata.
  await db.uocReceptionReceipt.delete({where:{id:current.r.id}});
  assert.deepEqual((await expect(delegate,{...invoke,request_id:randomUUID()},200)).output,{items:[]});
  await db.crm_Cases.update({where:{id:c.id},data:{assigned_to:owner.id}});
  await expect(delegate,{...invoke,request_id:randomUUID()},403);
  await db.crm_Cases.update({where:{id:c.id},data:{assigned_to:delegate.id}});
  delete process.env.UOC_INTERACTION_RETENTION_DAYS;
  await expect(delegate,{...invoke,request_id:randomUUID()},403);
  process.env.UOC_INTERACTION_RETENTION_DAYS="30";
  await expect(owner,{op:"revoke",agent_id:agent.id,grant_id:g.id},200);
  await expect(delegate,{...invoke,request_id:randomUUID()},403);

  const audit=await db.uocAgentAudit.findMany({where:{agent_id:agent.id,team_id:team.id}});
  const governance=await db.systemActivity.findMany({where:{team_id:team.id,resource:"UocInteraction"}});
  assert.equal(governance.length,2);
  const persisted=JSON.stringify({audit,governance});
  for(const secret of ["PRIVATE-CASE","a".repeat(64),"b".repeat(64),current.r.id])assert.ok(!persisted.includes(secret));
  console.log("Phase 6 governance PASS: retention, one-way suppression, no resurrection, read-only reconciliation, case-bound agent grant, source deletion, replay, revocation, and minimized audit");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
