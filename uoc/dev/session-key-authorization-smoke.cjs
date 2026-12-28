const {enrolled,mfaCode}=require('./privileged-fixture.cjs');
const {PrismaClient}=require('@prisma/client');
const bcrypt=require('bcryptjs');
const {randomBytes,createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const db=new PrismaClient();
const base='http://127.0.0.1:3000';
const suffix=()=>randomBytes(8).toString('hex');
const json=(method,body,headers={})=>({method,headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
const keyHeader=(raw)=>({authorization:'Bearer '+raw});
function client(){
 const cookies=new Map();
 return async function req(path,opts={}){
  const headers=new Headers(opts.headers);
  if(cookies.size)headers.set('cookie',[...cookies].map(([k,v])=>k+'='+v).join('; '));
  const result=await fetch(base+path,{...opts,headers,redirect:'manual',signal:AbortSignal.timeout(120000)});
  for(const c of result.headers.getSetCookie()){const pair=c.split(';')[0];const i=pair.indexOf('=');const key=pair.slice(0,i);const value=pair.slice(i+1);if(value)cookies.set(key,value);else cookies.delete(key);}
  return result;
 };
}
async function fixture(team,role){
 const password=suffix()+suffix();
 const user=await db.users.create({data:{email:'uoc-key-'+suffix()+'@example.invalid',name:'Synthetic '+role,password:await bcrypt.hash(createHash('sha256').update(password).digest('hex'),12),userStatus:'ACTIVE',team_id:team.id,team_role:role,termsAccepted:true,...enrolled(role)}});
 const req=client();
 const csrf=await(await req('/api/auth/csrf')).json();
 const login=await req('/api/auth/callback/credentials',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrfToken:csrf.csrfToken,email:user.email,password,mfaCode:await mfaCode(user),callbackUrl:base+'/sign-in',json:'true'})});
 assert.ok(login.status<400);
 assert.equal((await(await req('/api/auth/session')).json()).user?.id,user.id);
 return{user,req};
}
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:'Synthetic API A',slug:'api-a-'+suffix(),subscription_plan:'STARTER'}});
 const b=await db.team.create({data:{name:'Synthetic API B',slug:'api-b-'+suffix(),subscription_plan:'STARTER'}});
 const [admin,foreign,member,revokedSession,inactiveSession]=await Promise.all([fixture(a,'ADMIN'),fixture(b,'ADMIN'),fixture(a,'MEMBER'),fixture(a,'MEMBER'),fixture(a,'MEMBER')]);
 const lead=await db.crm_Leads.create({data:{lastName:'Synthetic key A',team_id:a.id,assigned_to:admin.user.id}});
 const foreignLead=await db.crm_Leads.create({data:{lastName:'Synthetic key B',team_id:b.id,assigned_to:foreign.user.id}});
 const anon=client();
 const createPath='/api/admin/api-keys';
 assert.equal((await anon(createPath,json('POST',{name:'Unauthorized'}))).status,401);
 assert.equal((await member.req(createPath,json('POST',{name:'No role'}))).status,403);
 const create=await admin.req(createPath,json('POST',{name:'Synthetic issued'}));
 assert.equal(create.status,200);
 const issued=await create.json();assert.match(issued.plainTextKey,/^sk_live_[a-f0-9]{32}$/);
 assert.equal(issued.key_hash,undefined);assert.equal(create.headers.get('cache-control'),'no-store');
 assert.equal((await anon('/api/v1/leads/'+lead.id,{headers:keyHeader(issued.plainTextKey)})).status,200);
 assert.equal((await anon('/api/v1/leads/'+foreignLead.id,{headers:keyHeader(issued.plainTextKey)})).status,404);
 assert.equal((await anon('/api/v1/leads/'+foreignLead.id,json('PUT',{lastName:'Unauthorized'},keyHeader(issued.plainTextKey)))).status,404);
 assert.equal((await foreign.req('/api/v1/leads/'+foreignLead.id,{headers:keyHeader(issued.plainTextKey)})).status,401);
 assert.equal((await foreign.req(createPath+'/'+issued.id,{method:'DELETE'})).status,404);

 const prefix='sk_live_'+randomBytes(2).toString('hex'),raw1=prefix+randomBytes(14).toString('hex'),raw2=prefix+randomBytes(14).toString('hex');
 const seed=async(raw,actor,team)=>db.crm_ApiKeys.create({data:{tenant_id:team.id,created_by:actor.user.id,name:'Collision fixture',key_prefix:prefix,key_hash:await bcrypt.hash(raw,10),status:'ACTIVE'}});
 const first=await seed(raw1,foreign,b),second=await seed(raw2,admin,a);
 assert.equal((await anon('/api/v1/leads/'+lead.id,{headers:keyHeader(raw2)})).status,200);
 assert.equal((await anon('/api/v1/leads/'+foreignLead.id,{headers:keyHeader(raw1)})).status,200);
 assert.equal((await anon('/api/v1/leads/'+lead.id,{headers:keyHeader(raw1)})).status,404);
 await db.users.update({where:{id:admin.user.id},data:{team_role:'MEMBER'}});
 assert.equal((await anon('/api/v1/leads/'+lead.id,{headers:keyHeader(raw2)})).status,401);
 await db.users.update({where:{id:admin.user.id},data:{team_role:'ADMIN'}});
 await db.team.update({where:{id:b.id},data:{status:'SUSPENDED'}});
 assert.equal((await anon('/api/v1/leads/'+foreignLead.id,{headers:keyHeader(raw1)})).status,401);
 assert.equal((await foreign.req('/api/crm/leads/list')).status,401);
 assert.equal((await admin.req(createPath+'/'+issued.id,{method:'DELETE'})).status,200);
 assert.equal((await anon('/api/v1/leads/'+lead.id,{headers:keyHeader(issued.plainTextKey)})).status,401);
 await db.users.update({where:{id:revokedSession.user.id},data:{session_version:{increment:1}}});
 assert.equal((await revokedSession.req('/api/crm/leads/list')).status,401);
 assert.equal((await(await revokedSession.req('/api/auth/session')).json()).user,undefined);
 await db.users.update({where:{id:inactiveSession.user.id},data:{userStatus:'INACTIVE'}});
 assert.equal((await inactiveSession.req('/api/crm/leads/list')).status,401);
 assert.equal((await anon('/api/v1/leads/'+lead.id,{headers:keyHeader('invalid')})).status,401);
 assert.ok(await db.crm_ApiLogs.count({where:{tenant_id:a.id,api_key_id:second.id,status_code:200}}));
 assert.ok(await db.crm_ApiLogs.count({where:{tenant_id:b.id,api_key_id:first.id,status_code:401}}));
 assert.ok(await db.systemActivity.count({where:{action:'API_KEY_DENIED',resource:'api_key'}}));
 assert.ok(await db.systemActivity.count({where:{action:'API_KEY_REVOKED',team_id:a.id}}));
 assert.equal((await db.crm_Leads.findUnique({where:{id:foreignLead.id}})).lastName,'Synthetic key B');
 console.log('Synthetic session revocation, inactive/suspended identities, key issuance/redaction, collisions, role changes, foreign/mixed credentials, revocation and audit checks passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
