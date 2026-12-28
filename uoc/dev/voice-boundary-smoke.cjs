const assert=require('node:assert/strict');
const {PrismaClient}=require('@prisma/client');
const {createHash,randomBytes,createHmac}=require('node:crypto');
const bcrypt=require('bcryptjs');
const {enrolled,mfaCode}=require('./privileged-fixture.cjs');
const db=new PrismaClient(),base='http://127.0.0.1:3000';
const suffix=()=>randomBytes(12).toString('hex'),email=()=>suffix()+'@example.invalid';
const payload=(method,data,headers={})=>({method,headers:{'content-type':'application/json',...headers},body:JSON.stringify(data)});
function client(){
 const cookies=new Map();
 return async(path,opts={})=>{
  const headers=new Headers(opts.headers);
  if(cookies.size)headers.set('cookie',[...cookies].map(([k,v])=>k+'='+v).join('; '));
  const res=await fetch(base+path,{...opts,headers,redirect:'manual',signal:AbortSignal.timeout(120000)});
  for(const c of res.headers.getSetCookie()){const part=c.split(';')[0],i=part.indexOf('=');const k=part.slice(0,i),v=part.slice(i+1);if(v)cookies.set(k,v);else cookies.delete(k);}
  return res;
 };
}
async function fixture(team,role='MEMBER'){
 const password=suffix()+suffix(),user=await db.users.create({data:{name:'Synthetic campaign',email:email(),team_id:team,team_role:role,userStatus:'ACTIVE',
  password:await bcrypt.hash(createHash('sha256').update(password).digest('hex'),12),termsAccepted:true,...enrolled(role)}});
 const req=client(),csrf=await(await req('/api/auth/csrf')).json();
 const login=await req('/api/auth/callback/credentials',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrfToken:csrf.csrfToken,email:user.email,password,mfaCode:await mfaCode(user),callbackUrl:base+'/sign-in',json:'true'})});
 assert.ok(login.status<400);assert.equal((await(await req('/api/auth/session')).json()).user?.id,user.id);
 return{user,req};
}
async function expect(req,path,method,body,status,headers){
 const r=await req(path,method==='GET'||method==='DELETE'?{method,headers}:payload(method,body,headers));assert.equal(r.status,status,method+' '+path+' '+(await r.clone().text()).slice(0,300));return r;
}
const {prismadb}=require('../../lib/prisma.ts');
const {verifyVoiceEvent,handleVoiceEvent}=require('../../lib/voice-event.ts');
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:'Voice A',slug:'voice-a-'+suffix()}}),b=await db.team.create({data:{name:'Voice B',slug:'voice-b-'+suffix()}});
 const [owner,peer,admin,foreign,viewer]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id,'ADMIN'),fixture(b.id),fixture(a.id,'VIEWER')]);
 const callId='test_'+suffix();
 const own=await db.crm_Leads.create({data:{lastName:'Local call',team_id:a.id,assigned_to:owner.user.id,phone:'+15555550100',connect_contact_id:callId,call_status:'INITIATED',opt_out:true}});
 const other=await db.crm_Leads.create({data:{lastName:'Foreign call',team_id:b.id,assigned_to:foreign.user.id,phone:own.phone,connect_contact_id:callId,call_status:'INITIATED'}});
 const activity=await db.crm_Lead_Activities.create({data:{lead:own.id,type:'retained_consent',user:owner.user.id}});
 const del='/api/crm/leads/'+own.id;
 await expect(client(),del,'DELETE',null,401);
 await expect(viewer.req,del,'DELETE',null,401);
 await expect(peer.req,del,'DELETE',null,404);
 await expect(foreign.req,del,'DELETE',null,404);
 await expect(owner.req,del,'DELETE',null,403,{'sec-fetch-site':'cross-site'});
 await expect(owner.req,del,'DELETE',null,409);
 await expect(admin.req,del,'DELETE',null,409);
 assert.equal((await db.crm_Leads.findUnique({where:{id:own.id}})).opt_out,true);
 assert.ok(await db.crm_Lead_Activities.findUnique({where:{id:activity.id}}));
 const status='/api/outreach/call/status/'+callId,stop='/api/outreach/call/stop/'+callId,init='/api/outreach/call/initiate';
 await expect(client(),status,'GET',null,401);
 await expect(peer.req,status,'GET',null,404);
 await expect(viewer.req,status,'GET',null,401);
 assert.deepEqual(await(await expect(owner.req,status,'GET',null,200)).json(),{contactId:callId,state:'INITIATED'});
 await expect(peer.req,stop,'POST',{},404);
 await expect(owner.req,stop,'POST',{},409);
 await expect(owner.req,init,'POST',{leadId:other.id},404);
 await expect(owner.req,init,'POST',{leadId:own.id,phone:'+15555550101'},400);
 await expect(owner.req,init,'POST',{leadId:own.id},409);
 await expect(client(),'/api/cron/process-voice','POST',{},401);
 assert.ok(process.env.CRON_SECRET);await expect(client(),'/api/cron/process-voice','POST',{},409,{authorization:'Bearer '+process.env.CRON_SECRET});
 const webhook='/api/voice/engage/webhook';
 await expect(client(),webhook,'POST',{leadId:own.id},403);
 const key=randomBytes(32).toString('hex'),keyB=randomBytes(32).toString('hex');
 process.env.UOC_VOICE_WEBHOOK_KEYS=JSON.stringify({[a.id]:key,[b.id]:keyB});
 const event={leadId:own.id,callId,eventId:'evt_'+suffix(),type:'call_connected',ts:Date.now()};
 const signed=(body,team=a.id,secret=key,tamper=false)=>{
  const raw=JSON.stringify(body),sig=createHmac('sha256',Buffer.from(secret,'hex')).update(team+'\n'+raw).digest('hex');
  return new Request('http://localhost'+webhook,{method:'POST',body:raw+(tamper?' ':''),headers:{'x-uoc-voice-tenant':team,'x-basaltecho-signature':sig}});
 };
 await assert.rejects(()=>verifyVoiceEvent(signed(event,a.id,key,true)),e=>e.status===401);
 await assert.rejects(()=>verifyVoiceEvent(signed(event,b.id,key)),e=>e.status===401);
 await assert.rejects(()=>verifyVoiceEvent(signed({...event,ts:Date.now()-25*3600000})),e=>e.status===400);
 await assert.rejects(()=>verifyVoiceEvent(signed({...event,callId:undefined})),e=>e.status===400);
 await assert.rejects(async()=>handleVoiceEvent(await verifyVoiceEvent(signed({...event,leadId:other.id}))),e=>e.status===404);
 const ev=await verifyVoiceEvent(signed(event));
 const race=await Promise.allSettled([handleVoiceEvent(ev),handleVoiceEvent(ev)]);
 assert.ok(race.some(x=>x.status==='fulfilled'&&x.value.applied));
 assert.equal((await handleVoiceEvent(ev)).duplicate,true);
 assert.equal(await db.inboundWebhookReceipt.count({where:{eventKey:ev.eventKey}}),1);
 assert.equal((await db.crm_Leads.findUnique({where:{id:own.id}})).call_status,'CONNECTED');
 assert.equal((await db.crm_Leads.findUnique({where:{id:other.id}})).call_status,'INITIATED');
 const next=async body=>handleVoiceEvent(await verifyVoiceEvent(signed({...event,eventId:'evt_'+suffix(),...body})));
 await next({type:'call_ended',durationSec:10});
 assert.equal((await db.crm_Leads.findUnique({where:{id:own.id}})).call_status,'ENDED');
 await next({type:'call_connected'});
 assert.equal((await db.crm_Leads.findUnique({where:{id:own.id}})).call_status,'ENDED');
 const review=await next({type:'tool_call',name:'schedule_meeting',args:{datetime:'2027-01-01T12:00:00Z',timezone:'America/Puerto_Rico'}});
 assert.equal(review.requiresReview,true);
 const stored=await db.crm_Leads.findUnique({where:{id:own.id}});assert.equal(stored.outreach_meeting_link,null);assert.equal(stored.pipeline_stage,'Identify');
 const clash=await db.crm_Leads.create({data:{lastName:'Ambiguous',team_id:a.id,assigned_to:peer.user.id,connect_contact_id:callId}});
 await expect(owner.req,status,'GET',null,404);
 await assert.rejects(async()=>next({type:'call_ended'}),e=>e.status===404);
 await db.crm_Leads.update({where:{id:clash.id},data:{connect_contact_id:null}});
 await db.users.update({where:{id:owner.user.id},data:{session_version:{increment:1}}});await expect(owner.req,status,'GET',null,401);
 console.log('Lead retention and scoped voice: HTTP role/origin/tenant/retention, provider dispatch denial, HMAC tenant binding/tamper/freshness, call correlation, durable replay, monotonic state, review-only meeting and revoked actor passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
