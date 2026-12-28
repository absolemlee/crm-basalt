const assert=require("node:assert/strict");
const {PrismaClient}=require("@prisma/client");
const {createHash,randomBytes}=require("node:crypto");
const bcrypt=require("bcryptjs");
const {prismadb}=require("../../lib/prisma.ts");
const {resolveMailboxActor}=require("../../lib/mailbox-sync.ts");
const {parseManualBatch,runManualBatch}=require("../../lib/manual-outreach.ts");
const {dispatchDelivery}=require("../../lib/outbound-delivery.ts");
const db=new PrismaClient(), base="http://127.0.0.1:3000";
const suffix=()=>randomBytes(12).toString("hex"), email=()=>suffix()+"@example.invalid";
const json=(data,headers={})=>({method:"POST",headers:{"content-type":"application/json",...headers},body:JSON.stringify(data)});
function client(){
 const cookies=new Map();
 return async(path,opts={})=>{
  const headers=new Headers(opts.headers);
  if(cookies.size)headers.set("cookie",[...cookies].map(([k,v])=>k+"="+v).join("; "));
  const res=await fetch(base+path,{...opts,headers,redirect:"manual",signal:AbortSignal.timeout(120000)});
  for(const c of res.headers.getSetCookie()){const part=c.split(";")[0],i=part.indexOf("=");const k=part.slice(0,i),v=part.slice(i+1);if(v)cookies.set(k,v);else cookies.delete(k);}
  return res;
 };
}
async function fixture(team,role="MEMBER"){
 const password=suffix()+suffix(), user=await db.users.create({data:{name:"Synthetic manual",email:email(),team_id:team,team_role:role,userStatus:"ACTIVE",
  password:await bcrypt.hash(createHash("sha256").update(password).digest("hex"),12),termsAccepted:true}});
 const req=client(), csrf=await(await req("/api/auth/csrf")).json();
 const login=await req("/api/auth/callback/credentials",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({csrfToken:csrf.csrfToken,email:user.email,password,callbackUrl:base+"/sign-in",json:"true"})});
 assert.ok(login.status<400);assert.equal((await(await req("/api/auth/session")).json()).user?.id,user.id);
 return {user,req};
}
async function main(){
 assert.match(process.env.DATABASE_URL||"",/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:"Manual A",slug:"manual-a-"+suffix()}});
 const b=await db.team.create({data:{name:"Manual B",slug:"manual-b-"+suffix()}});
 const [own,peer,foreign,viewer]=await Promise.all([fixture(a.id),fixture(a.id),fixture(b.id),fixture(a.id,"VIEWER")]);
 const actor=await resolveMailboxActor(own.user.id);assert.ok(actor);
 const campaign=(u,team,status="ACTIVE")=>db.crm_Outreach_Campaigns.create({data:{name:"Manual email",user:u,team_id:team,status,channels:["EMAIL"],prompt_override:"Synthetic stored campaign prompt"}});
 const [ca,cp,cb,paused]=await Promise.all([campaign(own.user.id,a.id),campaign(peer.user.id,a.id),campaign(foreign.user.id,b.id),campaign(own.user.id,a.id,"PAUSED")]);
 const lead=(u,team,rest={})=>db.crm_Leads.create({data:{lastName:"Synthetic manual",email:email(),team_id:team,assigned_to:u,...rest}});
 const [l,p,f,s]=await Promise.all([lead(own.user.id,a.id),lead(peer.user.id,a.id),lead(foreign.user.id,b.id),lead(own.user.id,a.id,{opt_out:true})]);
 const foreignAccount=await db.crm_Accounts.create({data:{v:1,name:"Foreign",team_id:b.id}});
 const corrupt=await lead(own.user.id,a.id,{accountsIDs:foreignAccount.id});
 const req=(id,ids)=>({campaignId:id,leadIds:ids});
 const path="/api/outreach/send";
 assert.equal((await client()(path,json(req(ca.id,[l.id])))).status,401);
 assert.equal((await viewer.req(path,json(req(ca.id,[l.id])))).status,401);
 assert.equal((await own.req(path,json(req(ca.id,[l.id]),{"sec-fetch-site":"cross-site"}))).status,403);
 for(const r of [req(cb.id,[l.id]),req(cp.id,[l.id]),req(paused.id,[l.id]),req(ca.id,[f.id]),req(ca.id,[p.id]),req(ca.id,[corrupt.id]),req(ca.id,[suffix()])]){
  assert.equal((await own.req(path,json(r))).status,403,JSON.stringify(r));
 }
 for(const extra of [{test:true,testEmail:email()},{senderMode:"personal"},{preGeneratedHtml:"unreviewed"},{campaignId:null},{leadIds:["client-candidate"]}]){
  assert.equal((await own.req(path,json({...req(ca.id,[l.id]),...extra}))).status,409);
 }
 assert.equal((await own.req(path,json(req(ca.id,[s.id])))).status,200);
 assert.deepEqual(parseManualBatch({...req(ca.id,[l.id,l.id]),leadData:[{id:l.id,email:email()}]}),req(ca.id,[l.id]));
 let generates=0,sends=0;
 const generate=async(_actor,t)=>{generates++;assert.equal(t.campaign.prompt_override,"Synthetic stored campaign prompt");assert.equal(t.lead.id,l.id);return {subject:"Synthetic manual draft",text:"No external email"}};
 const deliver=(input)=>dispatchDelivery(input,{generate:async d=>({subject:d.subject,text:d.text}),quota:async()=>true,record:async()=>{},
  transport:async(d,c)=>{assert.equal(d.recipient,l.email);assert.match(c.text,/Unsubscribe:/);sends++;return "manual-synthetic-"+suffix()}});
 const deps={generate,deliver};
 assert.equal(await runManualBatch(actor,req(ca.id,[l.id,f.id]),deps),null);
 assert.equal(generates,0);assert.equal(sends,0);
 const race=await Promise.all([runManualBatch(actor,req(ca.id,[l.id]),deps),runManualBatch(actor,req(ca.id,[l.id]),deps)]);
 assert.equal(race.reduce((n,r)=>n+r.sent,0),1);assert.equal(sends,1);
 const items=await db.crm_Outreach_Items.findMany({where:{campaign:ca.id,lead:l.id}});
 assert.equal(items.length,1);assert.equal(items[0].status,"SENT");assert.match(items[0].message_id,/^manual-synthetic-/);
 assert.equal((await db.crm_Outreach_Campaigns.findUnique({where:{id:ca.id}})).emails_sent,1);
 const duplicate=await lead(own.user.id,a.id,{email:l.email});
 assert.equal((await runManualBatch(actor,req(ca.id,[duplicate.id]),deps)).skipped,1);
 assert.equal((await runManualBatch(actor,req(ca.id,[l.id]),deps)).skipped,1);
 assert.equal(sends,1);
 const pendingCampaign=await campaign(own.user.id,a.id);
 const pItem=await db.crm_Outreach_Items.create({data:{campaign:pendingCampaign.id,lead:l.id,channel:"EMAIL",status:"PENDING",subject:"Reviewed existing",body_text:"Existing body"}});
 let used=false;
 const existing=await runManualBatch(actor,req(pendingCampaign.id,[l.id]),{generate:async()=>{throw Error("existing content should be used")},deliver:async input=>{
  assert.equal(input.itemId,pItem.id);used=true;return deliver(input);
 }});
 assert.equal(existing.sent,1);assert.ok(used);assert.equal(sends,2);
 await db.users.update({where:{id:own.user.id},data:{session_version:{increment:1}}});
 assert.equal(await runManualBatch(actor,req(ca.id,[l.id]),deps),null);
 assert.equal((await own.req(path,json(req(ca.id,[l.id])))).status,401);
 console.log("Manual outreach: strict HTTP session/origin/tenant/role, unknown and corrupt links denied, no client recipients or personal/test bypass, stable concurrent staging, shared claim, existing draft, duplicate and revoked actor denial passed.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
