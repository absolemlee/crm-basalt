import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { prismadb } from "../../lib/prisma";
import { resolveMailboxActor } from "../../lib/mailbox-sync";
import { dispatchDelivery } from "../../lib/outbound-delivery";
import { registerCronJob } from "../../lib/cron-scheduler";
import { sendTeamEmail } from "../../lib/email/team-mailer";
const db=new PrismaClient();
const suffix=()=>randomBytes(12).toString("hex");
const email=()=>suffix()+"@example.invalid";
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:"Outbound A",slug:"out-a-"+suffix()}});
 const b=await db.team.create({data:{name:"Outbound B",slug:"out-b-"+suffix()}});
 const user=async(team_id:string,team_role="MEMBER")=>db.users.create({data:{name:"Synthetic outbound",email:email(),team_id,team_role,userStatus:"ACTIVE"}});
 const [owner,peer,foreign,viewer]=await Promise.all([user(a.id),user(a.id),user(b.id),user(a.id,"VIEWER")]);
 const actor=await resolveMailboxActor(owner.id);assert.ok(actor);assert.equal(await resolveMailboxActor(viewer.id),null);
 const ca=await db.crm_Outreach_Campaigns.create({data:{name:"Outbound A",team_id:a.id,user:owner.id,status:"ACTIVE",followup_enabled:true,followup_delay_hours:1,followup_max_count:2}});
 const cb=await db.crm_Outreach_Campaigns.create({data:{name:"Outbound B",team_id:b.id,user:foreign.id,status:"ACTIVE"}});
 const inactive=await db.crm_Outreach_Campaigns.create({data:{name:"Paused",team_id:a.id,user:owner.id,status:"PAUSED"}});
 const lead=async(team_id:string,assigned_to:string,overrides:any={})=>db.crm_Leads.create({data:{lastName:"Synthetic",email:email(),team_id,assigned_to,...overrides}});
 const own=await lead(a.id,owner.id), other=await lead(b.id,foreign.id), same=await lead(a.id,peer.id), suppressed=await lead(a.id,owner.id,{opt_out:true});
 const contact=await db.crm_Contacts.create({data:{last_name:"Suppressed sibling",email:own.email,team_id:b.id,email_unsubscribed:true}});
 const localSuppression=await lead(a.id,owner.id);
 await db.crm_Contacts.create({data:{last_name:"Local suppression",email:localSuppression.email,team_id:a.id,email_unsubscribed:true}});
 const item=async(campaign:string,leadId:string,overrides:any={})=>db.crm_Outreach_Items.create({data:{campaign,lead:leadId,channel:"EMAIL",status:"PENDING",subject:"Synthetic",body_text:"Test-only body",...overrides}});
 const valid=await item(ca.id,own.id), cross=await item(ca.id,other.id), foreignCampaign=await item(cb.id,own.id), peerItem=await item(ca.id,same.id);
 const optedItem=await item(ca.id,suppressed.id), optSibling=await item(ca.id,localSuppression.id), wrongAddr=await item(ca.id,own.id,{candidate_email:email()});
 const paused=await item(inactive.id,own.id), wrongChannel=await item(ca.id,own.id,{channel:"SMS"});
 const fk=await db.crm_Accounts.create({data:{v:1,name:"Foreign account",team_id:b.id}});
 const wrongAccount=await item(ca.id,own.id,{account_id:fk.id});
 let sends=0, recorded=0;
 const deps={generate:async()=>({subject:"Synthetic email",text:"No actual send"}),quota:async()=>true,
   transport:async(d:any,c:any):Promise<string|null>=>{assert.equal(d.scope.actor.teamId,a.id);assert.equal(d.recipient,own.email);assert.match(c.text,/Unsubscribe: http:\/\/127\.0\.0\.1:3000\/api\/outreach\/unsubscribe\//);sends++;return "synthetic-"+suffix()},record:async()=>{recorded++}};
 const call=(id:string,kind:"initial"|"followup"="initial",d=deps)=>dispatchDelivery({actor,itemId:id,kind},d);
 for(const i of [cross,foreignCampaign,peerItem,optedItem,optSibling,wrongAddr,paused,wrongChannel,wrongAccount])assert.equal((await call(i.id)).status,"skipped");
 assert.equal(sends,0);
 const race=await Promise.all([call(valid.id),call(valid.id)]);assert.equal(race.filter(r=>r.status==="sent").length,1);assert.equal(sends,1);assert.equal(recorded,1);
 const sent=await db.crm_Outreach_Items.findUnique({where:{id:valid.id}});assert.equal(sent?.status,"SENT");assert.ok(sent?.message_id);
 assert.equal((await db.crm_Leads.findUnique({where:{id:own.id}}))?.outreach_status,"SENT");
 assert.equal((await call(valid.id)).status,"skipped");
 assert.equal((await call(valid.id,"followup")).status,"skipped"); // too early
 await db.crm_Outreach_Items.update({where:{id:valid.id},data:{sentAt:new Date(Date.now()-7200000)}});
 assert.equal((await call(valid.id,"followup")).status,"sent");assert.equal(sends,2);
 assert.equal((await db.crm_Outreach_Items.findUnique({where:{id:valid.id}}))?.followup_count,1);
 assert.equal((await call(valid.id,"followup")).status,"skipped"); // next delivery not due
 const uncertain=await item(ca.id,own.id);
 let attempts=0;const failed={...deps,transport:async()=>{attempts++;return null}};
 assert.equal((await call(uncertain.id,"initial",failed)).status,"review");assert.equal((await call(uncertain.id,"initial",failed)).status,"skipped");assert.equal(attempts,1);
 assert.equal((await db.outboundDeliveryAttempt.findUnique({where:{key:uncertain.id+":0"}}))?.status,"REVIEW_REQUIRED");
 assert.equal((await db.crm_Outreach_Items.findUnique({where:{id:uncertain.id}}))?.status,"PENDING");
 const foreignToken=suffix();await db.crm_Outreach_Items.update({where:{id:cross.id},data:{unsubscribe_token:foreignToken}});
 const unsub=await fetch("http://127.0.0.1:3000/api/outreach/unsubscribe/"+foreignToken);assert.equal(unsub.status,200);
 assert.equal((await db.crm_Leads.findUnique({where:{id:other.id}}))?.opt_out,false);
 assert.equal((await db.crm_Contacts.findUnique({where:{id:contact.id}}))?.email_unsubscribed,true);
 const unsubOwn=await fetch("http://127.0.0.1:3000/api/outreach/unsubscribe/"+sent!.unsubscribe_token);assert.equal(unsubOwn.status,200);
 assert.equal((await db.crm_Leads.findUnique({where:{id:own.id}}))?.opt_out,true);
 assert.equal((await call(valid.id,"followup")).status,"skipped");
 await assert.rejects(()=>registerCronJob({teamId:a.id,userId:owner.id,jobType:"AUTO_FOLLOWUP",campaignId:cb.id}),/Unauthorized/);
 await assert.rejects(()=>registerCronJob({teamId:a.id,userId:viewer.id,jobType:"AUTO_FOLLOWUP",campaignId:ca.id}),/unauthorized/i);
 const job=await registerCronJob({teamId:a.id,userId:owner.id,jobType:"AUTO_FOLLOWUP",campaignId:ca.id,intervalMs:3600000});assert.equal(job.team_id,a.id);
 await db.teamEmailConfig.create({data:{team_id:a.id,purpose:"OUTREACH",provider:"AWS_SES",from_email:"synthetic@example.invalid",verification_status:"VERIFIED"}});
 await assert.rejects(()=>sendTeamEmail(a.id,{to:"synthetic@example.invalid",subject:"synthetic",text:"synthetic",senderId:foreign.id},"OUTREACH"),/tenant mismatch/);
 await assert.rejects(()=>sendTeamEmail(a.id,{to:"synthetic@example.invalid",subject:"synthetic",text:"synthetic",senderId:owner.id},"OUTREACH"),/credentials unavailable/);
 const staleLead=await lead(a.id,owner.id);const staleItem=await item(ca.id,staleLead.id);
 await db.users.update({where:{id:owner.id},data:{session_version:{increment:1}}});
 assert.equal((await call(staleItem.id)).status,"skipped");
 for(const [method,path] of [["GET","/api/cron/process-outreach"],["GET","/api/cron/auto-followup"],["POST","/api/outreach/followup/"+own.id],["GET","/api/cron/jobs"]]){
  const res=await fetch("http://127.0.0.1:3000"+path,{method,headers:{"content-type":"application/json"},...(method==="POST"?{body:"{}"}:{})});assert.equal(res.status,401,path);
 }
 console.log("Outbound delivery: tenant/campaign/recipient+opt-out checks, one-use initial/followup claims, due timing, ambiguous send no retry, scoped unsubscribe, job and sender isolation passed.");
}
main().catch(err=>{console.error(err);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
