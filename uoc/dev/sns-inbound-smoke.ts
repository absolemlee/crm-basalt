import assert from "node:assert/strict";
import { randomBytes, randomUUID, generateKeyPairSync, sign } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { prismadb } from "../../lib/prisma";
import { authenticateSns, processVerifiedSns, SnsError, type SnsKind } from "../../lib/sns-inbound";
const db=new PrismaClient();
const suffix=()=>randomBytes(8).toString("hex");
const key=generateKeyPairSync("rsa",{modulusLength:2048});
const cert="https://sns.us-east-1.amazonaws.com/SimpleNotificationService-"+ "a".repeat(32)+".pem";
const topic=(kind:string)=>"arn:aws:sns:us-east-1:123456789012:synthetic-"+kind;
function envelope(kind:string,message:any, overrides:any={}){
 const b:any={Type:"Notification",MessageId:randomUUID(),TopicArn:topic(kind),Timestamp:new Date().toISOString(),Message:JSON.stringify(message),SignatureVersion:"2",SigningCertURL:cert,...overrides};
 const text=["Message","MessageId",...(Object.hasOwn(b,"Subject")?["Subject"]:[]),"Timestamp","TopicArn","Type"].map(f=>f+"\n"+b[f]+"\n").join("");
 b.Signature=sign("RSA-SHA256",Buffer.from(text),key.privateKey).toString("base64");
 return b;
}
const request=(body:any)=>new Request("http://example.invalid/webhook",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
let keyLoads=0;
const loadKey=async(url:URL)=>{keyLoads++;assert.equal(url.toString(),cert);return key.publicKey};
const auth=(body:any,kind:SnsKind)=>authenticateSns(request(body),kind,loadKey);
const denied=async(body:any,kind:SnsKind,status:number)=>assert.rejects(()=>auth(body,kind),(e:any)=>e instanceof SnsError&&e.status===status);
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:"SNS synthetic A",slug:"sns-a-"+suffix()}});
 const b=await db.team.create({data:{name:"SNS synthetic B",slug:"sns-b-"+suffix()}});
 process.env.UOC_SNS_TOPIC_MAP=JSON.stringify({[topic("ses")]:{teamId:a.id,kind:"ses"},[topic("sms")]:{teamId:a.id,kind:"sms"}});
 const email=suffix()+"@example.invalid", phone="+17875550123", dest="+19395550123";
 const owner=await db.users.create({data:{name:"SNS synthetic",email:suffix()+"@example.invalid",team_id:a.id,userStatus:"ACTIVE",team_role:"MEMBER"}});
 const own=await db.crm_Leads.create({data:{lastName:"Local SNS",team_id:a.id,assigned_to:owner.id,email,phone}});
 const other=await db.crm_Leads.create({data:{lastName:"Foreign SNS",team_id:b.id,email,phone}});
 const sameTenantPeer=await db.crm_Leads.create({data:{lastName:"Local duplicate email only",team_id:a.id,email}});
 const contact=await db.crm_Contacts.create({data:{last_name:"Local SNS",team_id:a.id,email}});
 const foreignContact=await db.crm_Contacts.create({data:{last_name:"Foreign SNS",team_id:b.id,email}});
 const ca=await db.crm_Outreach_Campaigns.create({data:{name:"SNS campaign A",team_id:a.id,user:owner.id}});
 const cb=await db.crm_Outreach_Campaigns.create({data:{name:"SNS campaign B",team_id:b.id}});
 const msg=suffix();
 await db.crm_Outreach_Items.create({data:{campaign:ca.id,lead:own.id,contact_id:contact.id,candidate_email:email,message_id:msg,channel:"EMAIL",status:"SENT"}});
 await db.crm_Outreach_Items.create({data:{campaign:cb.id,lead:other.id,contact_id:foreignContact.id,candidate_email:email,message_id:msg,channel:"EMAIL",status:"SENT"}});
 await db.teamSmsConfig.create({data:{team_id:a.id,sms_enabled:true,phone_number:dest}});
 const bounce={notificationType:"Bounce",mail:{messageId:msg},bounce:{bouncedRecipients:[{emailAddress:email}]}};
 const good=envelope("ses",bounce);
 const before=keyLoads;
 await denied({...good,Type:"SubscriptionConfirmation",SubscribeURL:"http://127.0.0.1:1234/private"},"ses",403);
 await denied({...good,SigningCertURL:"https://sns.us-east-1.amazonaws.com.evil.invalid/fake.pem"},"ses",403);
 await denied({...good,SigningCertURL:"http://127.0.0.1/private"},"ses",403);
 await denied({...good,SigningCertURL:cert+"?redirect=http://127.0.0.1"},"ses",403);
 await denied({...good,TopicArn:topic("other")},"ses",403);
 await denied(good,"sms",403);
 await denied({...good,SignatureVersion:"1"},"ses",403);
 await denied(envelope("ses",bounce,{Timestamp:new Date(Date.now()-25*3600000).toISOString()}),"ses",403);
 assert.equal(keyLoads,before);
 await denied({...good,Message:JSON.stringify({...bounce,notificationType:"Complaint"})},"ses",403);
 const valid=await auth(good,"ses");
 assert.equal((await processVerifiedSns(valid)).applied,true);
 assert.equal((await processVerifiedSns(valid)).duplicate,true);
 assert.equal((await db.crm_Leads.findUnique({where:{id:own.id}}))?.email_status,"bounced");
 assert.equal((await db.crm_Leads.findUnique({where:{id:other.id}}))?.email_status,"active");
 assert.equal((await db.crm_Leads.findUnique({where:{id:sameTenantPeer.id}}))?.email_status,"active");
 assert.equal((await db.crm_Contacts.findUnique({where:{id:contact.id}}))?.email_status,"bounced");
 assert.equal((await db.crm_Contacts.findUnique({where:{id:foreignContact.id}}))?.email_status,"active");
 const badMsg=suffix();
 await db.crm_Outreach_Items.create({data:{campaign:ca.id,lead:other.id,message_id:badMsg,candidate_email:email,channel:"EMAIL",status:"SENT"}});
 const bad=await auth(envelope("ses",{...bounce,mail:{messageId:badMsg}}),"ses");
 assert.equal((await processVerifiedSns(bad)).applied,false);
 const sms=envelope("sms",{originationNumber:phone,destinationNumber:dest,messageBody:"STOP"});
 const received=await auth(sms,"sms");
 assert.equal((await processVerifiedSns(received)).applied,true);assert.equal((await processVerifiedSns(received)).duplicate,true);
 assert.equal(await db.crm_Lead_Activities.count({where:{lead:own.id,type:"sms_received"}}),1);
 assert.equal(await db.crm_Lead_Activities.count({where:{lead:other.id,type:"sms_received"}}),0);
 assert.equal((await db.crm_Leads.findUnique({where:{id:own.id}}))?.opt_out,true);
 assert.equal((await db.crm_Leads.findUnique({where:{id:other.id}}))?.opt_out,false);
 assert.ok(await db.smsPhoneSuppression.findUnique({where:{teamId_phone:{teamId:a.id,phone}}}));
 assert.equal(await db.smsPhoneSuppression.findUnique({where:{teamId_phone:{teamId:b.id,phone}}}),null);
 const noLeadPhone="+17875550197";
 const noLeadStop=await auth(envelope("sms",{originationNumber:noLeadPhone,destinationNumber:dest,messageBody:"STOP"}),"sms");
 assert.equal((await processVerifiedSns(noLeadStop)).applied,true);assert.ok(await db.smsPhoneSuppression.findUnique({where:{teamId_phone:{teamId:a.id,phone:noLeadPhone}}}));
 const wrongDest=await auth(envelope("sms",{originationNumber:phone,destinationNumber:"+17875550199",messageBody:"fake"}),"sms");
 assert.equal((await processVerifiedSns(wrongDest)).applied,false);
 // Public HTTP routes must not follow confirmation URLs or accept unsigned notifications.
 for(const p of ["/api/webhooks/ses","/api/webhooks/sms"]){
   const res=await fetch("http://127.0.0.1:3000"+p,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({Type:"SubscriptionConfirmation",SubscribeURL:"http://127.0.0.1:1234/private"})});
   assert.equal(res.status,403,p);
   const forged=await fetch("http://127.0.0.1:3000"+p,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(good)});
   assert.ok([403,503].includes(forged.status),p);
 }
 for(const p of ["/api/webhooks/gmail","/api/webhooks/microsoft?validationToken=forged","/api/email/inbound","/api/resend/webhook","/api/outreach/reply","/api/voice/elevenlabs/pre-call"]){
   const res=await fetch("http://127.0.0.1:3000"+p,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({origin:"forged",SubscribeURL:"http://127.0.0.1:1234/private",caller_id:phone})});
   assert.equal(res.status,410,p);
 }
 const toggle=await fetch("http://127.0.0.1:3000/api/campaigns/"+ca.id+"/auto-reply",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({enabled:true})});assert.equal(toggle.status,401);
 console.log("Inbound webhook: genuine RSA signature, topic and cert host restrictions, tamper and replay denial, same-tenant correlated delivery and SMS, quarantine HTTP and no external side effects passed.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
