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
const {resolveMailboxActor}=require('../../lib/mailbox-sync.ts');
const {parseSms,dispatchSms,configuredSms,trustedSmsBinding}=require('../../lib/sms-dispatch.ts');
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:'SMS A',slug:'sms-a-'+suffix()}}),b=await db.team.create({data:{name:'SMS B',slug:'sms-b-'+suffix()}});
 const [owner,peer,admin,foreign,viewer]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id,'ADMIN'),fixture(b.id),fixture(a.id,'VIEWER')]);
 const actor=await resolveMailboxActor(owner.user.id);assert.ok(actor);
 const person=(u,t,phone)=>db.crm_Leads.create({data:{lastName:'Synthetic SMS',assigned_to:u,team_id:t,phone,opt_in_boolean:true}});
 const [own,other,peerLead,uncertain,opted,daily]=await Promise.all([
  person(owner.user.id,a.id,'+15555550101'),person(foreign.user.id,b.id,'+15555550101'),person(peer.user.id,a.id,'+15555550102'),
  person(owner.user.id,a.id,'+15555550103'),person(owner.user.id,a.id,'+15555550104'),person(owner.user.id,a.id,'+15555550105')]);
 const root='/api/outreach/sms',consent=root+'/consent',status=root+'/status',config='/api/teams/'+a.id+'/sms-config';
 await expect(client(),root,'POST',{leadIds:[own.id],text:'Synthetic'},401);
 await expect(viewer.req,root,'POST',{leadIds:[own.id],text:'Synthetic'},401);
 await expect(owner.req,root,'POST',{leadIds:[own.id],text:'Synthetic'},403,{'sec-fetch-site':'cross-site'});
 await expect(owner.req,root,'POST',{leadIds:[other.id],text:'Synthetic'},404);
 await expect(owner.req,root,'POST',{leadIds:[peerLead.id],text:'Synthetic'},404);
 await expect(owner.req,root,'POST',{leadIds:[own.id],text:'Synthetic'},409); // email opt-in insufficient
 await expect(owner.req,root,'POST',{leadIds:[own.id],text:'Synthetic',test:true},409);
 await expect(owner.req,config,'GET',null,403);
 await expect(foreign.req,config,'GET',null,403);
 await expect(admin.req,config,'POST',{team_id:b.id},403);
 await expect(admin.req,config,'POST',{brand_status:'APPROVED'},403);
 await expect(admin.req,config,'POST',{brand_name:'Synthetic brand',brand_status:'PENDING',campaign_use_case:'MARKETING'},200);
 const attest=l=>({action:'record',leadId:l.id,phone:l.phone,attestsExplicitMarketingSmsConsent:true,evidenceRef:'synthetic-evidence',grantedAt:new Date(Date.now()-1000).toISOString()});
 await expect(owner.req,consent,'POST',attest(own),403);
 await expect(admin.req,consent,'POST',attest(other),404);
 await expect(admin.req,consent,'POST',{...attest(own),phone:'+15555550109'},400);
 await expect(admin.req,consent,'POST',{...attest(own),attestsExplicitMarketingSmsConsent:false},400);
 for(const l of [own,uncertain,opted,daily])await expect(admin.req,consent,'POST',attest(l),200);
 await expect(admin.req,consent,'POST',attest(own),409);
 await expect(admin.req,consent,'POST',{action:'revoke',leadId:opted.id,phone:opted.phone},200);
 await expect(admin.req,consent,'POST',attest(opted),409);
 assert.equal((await db.crm_Leads.findUnique({where:{id:opted.id}})).opt_out,true);
 assert.equal((await db.crm_Leads.findUnique({where:{id:other.id}})).opt_out,false);
 await expect(owner.req,root,'POST',{leadIds:[opted.id],text:'Synthetic'},409);
 assert.equal((await(await expect(owner.req,status,'GET',null,200)).json()).configured,false);
 await expect(owner.req,root,'POST',{leadIds:[own.id],text:'Synthetic'},409);
 const binding={phone:'+17875550191',arn:'arn:aws:sms-voice:us-east-1:123456789012:phone-number/phone-synthetic',brandId:'brand-synthetic',campaignId:'campaign-synthetic'};
 process.env.UOC_SMS_TRANSPORT_MAP=JSON.stringify({[a.id]:binding,[b.id]:binding});assert.equal(trustedSmsBinding(a.id),null);
 process.env.UOC_SMS_TRANSPORT_MAP=JSON.stringify({[a.id]:binding});
 await db.teamSmsConfig.update({where:{team_id:a.id},data:{brand_status:'APPROVED',campaign_status:'APPROVED',sms_enabled:true,brand_registration_id:binding.brandId,campaign_registration_id:binding.campaignId,phone_number:binding.phone,phone_number_arn:binding.arn,phone_number_status:'ACTIVE',daily_limit:2}});
 assert.ok(await configuredSms(prismadb,actor));
 let count=0,recorded=0;
 const deps={feature:async()=>true,quota:async()=>true,record:async()=>{recorded++},transport:async(cfg,to,text)=>{count++;assert.equal(cfg.arn,binding.arn);assert.equal(to,own.phone);assert.match(text,/Reply STOP to opt out\.$/);return 'synthetic-receipt'}};
 const req=parseSms({leadIds:[own.id],text:'Synthetic reviewed message'});
 const race=await Promise.allSettled([dispatchSms(actor,req,deps),dispatchSms(actor,req,deps)]);
 assert.ok(race.some(x=>x.status==='fulfilled'&&x.value.sent===1));
 assert.equal(count,1);assert.equal(recorded,1);
 assert.equal((await dispatchSms(actor,req,deps)).sent,1);assert.equal(count,1);
 assert.equal(await db.crm_Lead_Activities.count({where:{lead:own.id,type:'sms_sent'}}),1);
 const fail=parseSms({leadIds:[uncertain.id],text:'Uncertain receipt'});
 let attempts=0;
 const bad={...deps,transport:async()=>{attempts++;return null}};
 assert.equal((await dispatchSms(actor,fail,bad)).errors,1);assert.equal((await dispatchSms(actor,fail,bad)).errors,1);assert.equal(attempts,1);
 assert.equal(await db.crm_Lead_Activities.count({where:{lead:uncertain.id,type:'sms_sent'}}),0);
 await assert.rejects(()=>dispatchSms(actor,parseSms({leadIds:[daily.id],text:'Quota exceeded'}),deps),e=>e.status===429);
 await db.users.update({where:{id:owner.user.id},data:{session_version:{increment:1}}});await expect(owner.req,status,'GET',null,401);
 console.log('SMS: HTTP role, origin, tenant, explicit consent, retained revocation, configuration control, mock verified transport, durable claim and uncertain receipt, atomic daily attempt limit and revoked actor passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
