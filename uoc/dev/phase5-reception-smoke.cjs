// End-to-end acceptance: real Next route + Mongo transaction, actual Mameyal
// Worker and SQLite queue. Only loopback transport; no external service.
const {PrismaClient}=require('@prisma/client');
const {DatabaseSync}=require('node:sqlite');
const {randomUUID,randomBytes,createHmac,createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const assert=require('node:assert/strict');
const bcrypt=require('bcryptjs');
const {enrolled,mfaCode}=require('./privileged-fixture.cjs');
const db=new PrismaClient();
const base='http://127.0.0.1:3000/api/uoc/reception/intake';
const endpoint='https://crm.test.invalid/api/uoc/reception/intake';
const key=process.env.UOC_MAMEYAL_CRM_KEY,keyId=process.env.UOC_MAMEYAL_CRM_KEY_ID;
const source='appgprj_6b2fc93fc42481918abb3a08a585df4f';
const suffix=()=>randomBytes(8).toString('hex');
const nativeFetch=globalThis.fetch;
const payload=(more={})=>({version:1,source_id:source,request_id:randomUUID(),subject_ref:'a'.repeat(64),route:'service',context:'general',body:'Solicitud sintética de prueba',approved_at:new Date().toISOString(),confirmed:true,...more});
function headers(raw,ts=String(Math.floor(Date.now()/1000)),id=keyId,secret=key){
 return {'content-type':'application/json','x-uoc-key-id':id,'x-uoc-timestamp':ts,'x-uoc-signature':createHmac('sha256',Buffer.from(secret,'hex')).update(['mameyal.crm.v1',id,ts,raw].join('\n')).digest('hex')};
}
async function signed(p,override={},ts){
 const raw=JSON.stringify(p);
 const r=await nativeFetch(base,{method:'POST',headers:{...headers(raw,ts),...override},body:raw,signal:AbortSignal.timeout(120000)});
 const t=await r.text();return {status:r.status,body:JSON.parse(t)};
}
async function expect(p,status,override,ts){const r=await signed(p,override,ts);assert.equal(r.status,status,JSON.stringify(r));return r.body;}
async function fixture(){
 const team=await db.team.create({data:{name:'Phase 5 fixture',slug:'reception-'+suffix()}});
 const password=suffix()+suffix();
 const user=await db.users.create({data:{password:await bcrypt.hash(createHash('sha256').update(password).digest('hex'),12),...enrolled('ADMIN'),email:'reception-'+suffix()+'@example.invalid',name:'Reception test',userStatus:'ACTIVE',team_id:team.id,team_role:'ADMIN',termsAccepted:true,mustChangePassword:false}});
 const agent=await db.uocAgent.create({data:{owner_id:user.id,home_team_id:team.id,kind:'RECEPTION',status:'ACTIVE',revision:1}});
 return {team,user,agent,password};
}
async function getCases(fixture){
 const jar=new Map(),root='http://127.0.0.1:3000';
 async function req(path,options={}){
  const h=new Headers(options.headers);h.set('cookie',[...jar].map(([k,v])=>k+'='+v).join('; '));
  const r=await nativeFetch(root+path,{...options,headers:h,redirect:'manual',signal:AbortSignal.timeout(120000)});
  for(const c of r.headers.getSetCookie()){const pair=c.split(';')[0],i=pair.indexOf('=');jar.set(pair.slice(0,i),pair.slice(i+1));}
  return r;
 }
 const csrf=await(await req('/api/auth/csrf')).json();
 await req('/api/auth/callback/credentials',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrfToken:csrf.csrfToken,email:fixture.user.email,password:fixture.password,mfaCode:await mfaCode(fixture.user),callbackUrl:root+'/sign-in',json:'true'})});
 assert.equal((await(await req('/api/auth/session')).json()).user?.id,fixture.user.id);
 const cases=await req('/api/crm/cases');assert.equal(cases.status,200);
 return cases.json();
}
async function main(){
 assert.equal(process.env.DATABASE_URL,'mongodb://mongo:27017/uoc_dev?replicaSet=uocdev');
 assert.match(key,/^[a-f0-9]{64}$/);assert.ok(keyId);
 const a=await fixture(),b=await fixture();
 const initial=payload();
 await expect(initial,403);
 const binding=await db.uocReceptionBinding.create({data:{key_id:keyId,source_id:source,owner_id:a.user.id,team_id:a.team.id,agent_id:a.agent.id,agent_revision:1,status:'ACTIVE',expires_at:new Date(Date.now()+3600000)}});
 await expect(initial,403,{'x-uoc-signature':'0'.repeat(64)});
 await expect(initial,403,{'x-uoc-key-id':'unknown'});
 await expect(initial,403,{},String(Math.floor(Date.now()/1000)-301));
 await expect(initial,403,{cookie:'example=1'});
 await expect(initial,403,{origin:'https://untrusted.invalid'});
 await expect({...initial,team_id:b.team.id},400);
 await expect({...initial,confirmed:false},400);
 await expect({...initial,source_id:'invalid'},400);
 await expect({...initial,approved_at:new Date(Date.now()+120000).toISOString()},400);
 const receipt=await expect(initial,201);
 assert.match(receipt.case_ref,/^MR-[A-F0-9]{24}$/);
 assert.deepEqual(await expect(initial,200),receipt);
 await expect({...initial,body:'Texto alterado'},409);
 await expect({...initial,subject_ref:'b'.repeat(64)},409);
 const first=await db.uocReceptionReceipt.findUnique({where:{source_id_request_id:{source_id:source,request_id:initial.request_id}}});
 assert.equal(first.team_id,a.team.id);assert.equal(first.agent_id,a.agent.id);
 const entry=await db.crm_Cases.findUnique({where:{id:first.case_id}});
 assert.equal(entry.description,initial.body);assert.equal(entry.team_id,a.team.id);assert.equal(entry.assigned_to,a.user.id);assert.equal(entry.status,'NEW');
 assert.equal(await db.crm_Cases.count({where:{team_id:b.team.id}}),0);
 // Even a validly signed retry cannot change the destination tenant.
 await db.uocReceptionBinding.update({where:{id:binding.id},data:{team_id:b.team.id,agent_id:b.agent.id,owner_id:b.user.id}});
 await expect(initial,409);
 await db.uocReceptionBinding.update({where:{id:binding.id},data:{team_id:a.team.id,agent_id:a.agent.id,owner_id:a.user.id}});
 // Contending delivery cannot create duplicate cases; a retry recovers receipt.
 const concurrent=payload();
 const two=await Promise.all([signed(concurrent),signed(concurrent)]);
 assert.equal(two.filter(x=>x.status===201).length,1,JSON.stringify(two));
 assert.ok(two.every(x=>[200,201,503].includes(x.status)),JSON.stringify(two));
 await expect(concurrent,200);
 await db.uocReceptionBinding.update({where:{id:binding.id},data:{status:'REVOKED'}});
 await expect(payload(),403);await expect(initial,403);
 await db.uocReceptionBinding.update({where:{id:binding.id},data:{status:'ACTIVE',expires_at:new Date(Date.now()-1000)}});
 await expect(payload(),403);
 await db.uocReceptionBinding.update({where:{id:binding.id},data:{expires_at:new Date(Date.now()+3600000)}});
 await db.uocAgent.update({where:{id:a.agent.id},data:{revision:2}});
 await expect(payload(),403);
 await db.uocReceptionBinding.update({where:{id:binding.id},data:{agent_revision:2}});
 await db.users.update({where:{id:a.user.id},data:{team_role:'VIEWER'}});
 await expect(payload(),403);
 await db.users.update({where:{id:a.user.id},data:{team_role:'ADMIN'}});
 await db.team.update({where:{id:a.team.id},data:{status:'SUSPENDED'}});
 await expect(payload(),403);
 await db.team.update({where:{id:a.team.id},data:{status:'ACTIVE'}});
 // Use the original reception worker, including the queue and explicit approval.
 const {default:worker}=await import('../phase5/mameyal/worker.mjs');
 const sqlite=new DatabaseSync(':memory:');
 for(const filename of ['0000_reception.sql','0001_crm_transfer.sql'])sqlite.exec(readFileSync('uoc/phase5/mameyal/'+filename,'utf8'));
 class Statement{
  constructor(s){this.s=s;this.a=[]}bind(...a){this.a=a;return this}
  async first(){return sqlite.prepare(this.s).get(...this.a)||null}
  async all(){return {results:sqlite.prepare(this.s).all(...this.a)}}
  async run(){return sqlite.prepare(this.s).run(...this.a)}
 }
 const env={DB:{prepare:s=>new Statement(s),batch:async ss=>{sqlite.exec('BEGIN');try{const r=[];for(const s of ss)r.push(await s.run());sqlite.exec('COMMIT');return r}catch(e){sqlite.exec('ROLLBACK');throw e}}},MAMEYAL_CRM_URL:endpoint,MAMEYAL_CRM_KEY:key,MAMEYAL_CRM_KEY_ID:keyId,MAMEYAL_CRM_SUBJECT_KEY:randomBytes(32).toString('hex')};
 const who='synthetic-site-user',id=randomUUID(),approved='Necesito orientación sobre servicios para mi negocio.';
 async function call(path,method='GET',data,owner=who,extra={}){
  const r=await worker.fetch(new Request('https://mameyal.test.invalid'+path,{method,headers:{'oai-authenticated-user-id':owner,'content-type':'application/json',...extra},...(data===undefined?{}:{body:JSON.stringify(data)})}),env);
  return {status:r.status,body:await r.json()};
 }
 let sends=0;
 globalThis.fetch=async(target,options)=>{
  assert.equal(target,endpoint);assert.equal(options.redirect,'error');sends++;
  const r=await nativeFetch(base,options);
  // Simulate loss of the first successful receipt after the CRM commits.
  if(sends===1){assert.equal(r.status,201);return new Response('lost receipt',{status:503});}
  return r;
 };
 try{
  assert.equal((await call('/api/requests','POST',{id,route:'business',context:'general',body:approved,confirmed:false})).status,400);
  assert.equal((await call('/api/requests','POST',{id,route:'business',context:'general',body:approved,confirmed:true})).status,201);
  assert.equal(sends,0);
  const path='/api/requests/'+id+'/crm';
  assert.equal((await call(path,'POST',{confirmed:true},'foreign-site-user')).status,404);
  assert.equal((await call(path,'POST',{confirmed:false})).status,400);
  assert.equal((await call(path,'POST',{confirmed:true},who,{origin:'https://evil.invalid'})).status,403);
  assert.equal(sends,0);
  assert.equal((await call(path,'POST',{confirmed:true})).status,503);
  assert.equal((await call('/api/requests')).body.requests[0].crm_status,'pending');
  const retry=await call(path,'POST',{confirmed:true});assert.equal(retry.status,200);assert.equal(retry.body.status,'received');
  assert.deepEqual((await call(path,'POST',{confirmed:true})).body,retry.body);assert.equal(sends,2);
  assert.equal((await call('/api/requests')).body.requests[0].crm_case_ref,retry.body.case_ref);
  assert.equal((await call('/api/requests','GET',undefined,'foreign-site-user')).body.requests.length,0);
  const final=await db.uocReceptionReceipt.findUnique({where:{source_id_request_id:{source_id:source,request_id:id}}});
  assert.equal(final.subject_ref,createHmac('sha256',Buffer.from(env.MAMEYAL_CRM_SUBJECT_KEY,'hex')).update(source+'\n'+who).digest('hex'));
  assert.equal((await db.crm_Cases.findUnique({where:{id:final.case_id}})).description,approved);
  assert.equal(sqlite.prepare("SELECT count(*) n FROM request_events WHERE kind='crm_transfer_received'").get().n,1);
 }finally{globalThis.fetch=nativeFetch;sqlite.close();}
 assert.equal(await db.uocReceptionReceipt.count({where:{team_id:a.team.id}}),3);
 assert.equal(await db.crm_Cases.count({where:{team_id:a.team.id}}),3);
 assert.equal(await db.crm_Cases.count({where:{team_id:b.team.id}}),0);
 const visible=await getCases(a);assert.equal(visible.filter(c=>c.case_number.startsWith('MR-')).length,3);
 assert.equal((await getCases(b)).length,0);
 const audits=await db.uocAgentAudit.findMany({where:{capability:'reception.case.intake',agent_id:a.agent.id}});
 assert.equal(audits.filter(x=>x.decision==='SUCCEEDED').length,3);assert.equal(audits.filter(x=>x.decision==='AUTHORIZED').length,3);assert.ok(audits.some(x=>x.decision==='DENIED'));
 assert.ok(!JSON.stringify(audits).includes(approved));assert.ok(!JSON.stringify(audits).includes(who));
 console.log('Phase 5 PASS: signed intake, strict envelope, consent, tenant/agent binding, revocation/expiry, concurrent retry, real Mongo case and redacted audit, Mameyal Worker-to-CRM lost-receipt recovery, no external network.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
