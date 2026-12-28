const assert=require('node:assert/strict');
const {PrismaClient}=require('@prisma/client');
const {createHash,randomBytes,createHmac,randomUUID}=require('node:crypto');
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
const {resolveMailboxActor}=require('../../lib/mailbox-sync.ts');
const {parseVoice,dispatchVoice,terminateVoice,trustedVoiceBinding}=require('../../lib/voice-dispatch.ts');
const {verifyVoiceEvent,handleVoiceEvent}=require('../../lib/voice-event.ts');
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:'Dispatch A',slug:'voice-dispatch-a-'+suffix()}}),b=await db.team.create({data:{name:'Dispatch B',slug:'voice-dispatch-b-'+suffix()}});
 const [owner,peer,admin,foreign,viewer]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id,'ADMIN'),fixture(b.id),fixture(a.id,'VIEWER')]);
 const actor=await resolveMailboxActor(owner.user.id),manager=await resolveMailboxActor(admin.user.id),other=await resolveMailboxActor(foreign.user.id);assert.ok(actor&&manager&&other);
 const person=(u,t,phone)=>db.crm_Leads.create({data:{lastName:'Synthetic voice',assigned_to:u,team_id:t,phone,opt_in_boolean:true}});
 const [own,foreignLead,peerLead,uncertain,opted,third,daily]=await Promise.all([
 person(owner.user.id,a.id,'+15555550201'),person(foreign.user.id,b.id,'+15555550201'),person(peer.user.id,a.id,'+15555550202'),
 person(owner.user.id,a.id,'+15555550203'),person(owner.user.id,a.id,'+15555550204'),person(owner.user.id,a.id,'+15555550205'),person(owner.user.id,a.id,'+15555550206')]);
 const init='/api/outreach/call/initiate',consent='/api/outreach/call/consent';
 await expect(client(),init,'POST',{leadId:own.id},401);
 await expect(viewer.req,init,'POST',{leadId:own.id},401);
 await expect(owner.req,init,'POST',{leadId:own.id},403,{'sec-fetch-site':'cross-site'});
 await expect(owner.req,init,'POST',{leadId:foreignLead.id},404);
 await expect(owner.req,init,'POST',{leadId:peerLead.id},404);
 await expect(owner.req,init,'POST',{leadId:own.id},409);
 await expect(owner.req,init,'POST',{leadId:own.id,agentId:'untrusted'},400);
 await expect(owner.req,'/api/voice/elevenlabs/outbound','POST',{leadId:foreignLead.id,destination:own.phone},404);
 await expect(owner.req,'/api/voice/elevenlabs/outbound','POST',{leadId:own.id,destination:own.phone},409);
 await expect(owner.req,'/api/voice/elevenlabs/hangup','POST',{callSid:'arbitrary'},404);
 await expect(owner.req,'/api/voice/elevenlabs/call-status?callSid=CA'+'1'.repeat(32),'GET',null,404);
 const attest=l=>({action:'record',leadId:l.id,phone:l.phone,attestsExplicitVoiceConsent:true,evidenceRef:'synthetic-voice-permission',grantedAt:new Date(Date.now()-1000).toISOString()});
 await expect(owner.req,consent,'POST',attest(own),403);
 await expect(admin.req,consent,'POST',attest(foreignLead),404);
 await expect(admin.req,consent,'POST',{...attest(own),phone:'+15555550299'},400);
 for(const l of [own,uncertain,opted,third,daily])await expect(admin.req,consent,'POST',attest(l),200);
 await expect(admin.req,consent,'POST',attest(own),409);
 await expect(admin.req,consent,'POST',{action:'revoke',leadId:opted.id,phone:opted.phone},200);
 await expect(admin.req,consent,'POST',attest(opted),409);
 await expect(owner.req,init,'POST',{leadId:opted.id},409);
 await expect(owner.req,init,'POST',{leadId:own.id},409); // no live environment binding
 const binding={region:'us-east-1',instanceId:randomUUID(),flowId:randomUUID(),sourcePhone:'+17875550299',dailyLimit:3};
 process.env.UOC_VOICE_TRANSPORT_MAP=JSON.stringify({[a.id]:binding,[b.id]:binding});assert.equal(trustedVoiceBinding(a.id),null);
 process.env.UOC_VOICE_TRANSPORT_MAP=JSON.stringify({[a.id]:binding});
 let starts=0,stops=0;
 const first=randomUUID(),second=randomUUID();
 const deps={feature:async()=>true,quota:async()=>true,start:async(cfg,to,key,leadId,teamId)=>{starts++;assert.equal(cfg.instanceId,binding.instanceId);assert.equal(teamId,a.id);assert.match(key,/^[0-9a-f]{64}$/);return to===own.phone?first:second},stop:async(cfg,id)=>{stops++;assert.equal(cfg.instanceId,binding.instanceId);assert.equal(id,first)}};
 const req=parseVoice({leadId:own.id,requestId:randomUUID()});
 const race=await Promise.allSettled([dispatchVoice(actor,req,deps),dispatchVoice(manager,req,deps)]);
 assert.ok(race.some(x=>x.status==='fulfilled'&&x.value.status==='accepted'));assert.equal(starts,1);
 assert.equal((await dispatchVoice(actor,req,deps)).contactId,first);assert.equal(starts,1);
 assert.equal((await dispatchVoice(actor,parseVoice({leadId:own.id,requestId:randomUUID()}),deps)).status,'review');assert.equal(starts,1);
 assert.equal((await db.crm_Leads.findUnique({where:{id:own.id}})).connect_contact_id,first);
 assert.equal(await db.voiceCallLock.count({where:{teamId:a.id}}),1);
 assert.equal(await db.voiceProviderReceipt.count({where:{teamId:a.id}}),1);
 await assert.rejects(()=>terminateVoice(other,first,deps),e=>e.status===404);assert.equal(stops,0);
 const stopRace=await Promise.allSettled([terminateVoice(actor,first,deps),terminateVoice(manager,first,deps)]);
 assert.ok(stopRace.some(x=>x.status==='fulfilled'&&x.value.status==='ended'));assert.equal(stops,1);
 assert.equal((await terminateVoice(actor,first,deps)).status,'ended');assert.equal(stops,1);
 assert.equal(await db.voiceCallLock.count({where:{teamId:a.id}}),0);
 const fail=parseVoice({leadId:uncertain.id,requestId:randomUUID()});let errors=0;
 const bad={...deps,start:async()=>{errors++;throw Error('uncertain')}};
 assert.equal((await dispatchVoice(actor,fail,bad)).status,'review');assert.equal((await dispatchVoice(actor,fail,bad)).status,'review');assert.equal(errors,1);
 assert.equal((await dispatchVoice(actor,parseVoice({leadId:uncertain.id,requestId:randomUUID()}),bad)).status,'review');assert.equal(errors,1);
 assert.equal(await db.voiceCallLock.count({where:{teamId:a.id}}),1);
 const yes=await dispatchVoice(actor,parseVoice({leadId:third.id,requestId:randomUUID()}),deps);assert.equal(yes.contactId,second);
 const event={leadId:third.id,callId:second,eventId:'evt_'+suffix(),type:'call_ended',ts:Date.now(),durationSec:30};
 const key=randomBytes(32).toString('hex');process.env.UOC_VOICE_WEBHOOK_KEYS=JSON.stringify({[a.id]:key});
 const raw=JSON.stringify(event),sig=createHmac('sha256',Buffer.from(key,'hex')).update(a.id+'\n'+raw).digest('hex');
 const verified=await verifyVoiceEvent(new Request('http://localhost',{method:'POST',body:raw,headers:{'x-uoc-voice-tenant':a.id,'x-basaltecho-signature':sig}}));
 await handleVoiceEvent(verified);assert.equal((await handleVoiceEvent(verified)).duplicate,true);
 assert.equal((await db.voiceDispatchAttempt.findFirst({where:{contactId:second,teamId:a.id}})).status,'ENDED');
 assert.equal(await db.voiceCallLock.count({where:{teamId:a.id}}),1); // only uncertain attempt
 await assert.rejects(()=>dispatchVoice(actor,parseVoice({leadId:daily.id}),deps),e=>e.status===429);
 await db.users.update({where:{id:owner.user.id},data:{session_version:{increment:1}}});await expect(owner.req,init,'POST',{leadId:daily.id},401);
 console.log('Voice dispatch: actual HTTP scope, consent, legacy transport denial, synthetic Connect receipts, phone/lead lock, cross-actor retry, termination, signed end release, uncertainty and day cap passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
