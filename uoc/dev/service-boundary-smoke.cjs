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
async function fixture(team,role,legacyAdmin=false){
 const password=suffix()+suffix();
 const user=await db.users.create({data:{email:'uoc-key-'+suffix()+'@example.invalid',name:'Synthetic '+role,password:await bcrypt.hash(createHash('sha256').update(password).digest('hex'),12),userStatus:'ACTIVE',team_id:team.id,team_role:role,termsAccepted:true,...enrolled(role,legacyAdmin)}});
 const req=client();
 const csrf=await(await req('/api/auth/csrf')).json();
 const login=await req('/api/auth/callback/credentials',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrfToken:csrf.csrfToken,email:user.email,password,mfaCode:await mfaCode(user),callbackUrl:base+'/sign-in',json:'true'})});
 assert.ok(login.status<400);
 assert.equal((await(await req('/api/auth/session')).json()).user?.id,user.id);
 return{user,req,password};
}

async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 assert.ok(process.env.CRON_SECRET?.trim(),'test requires configured cron secret');
 const a=await db.team.create({data:{name:'Synthetic service A',slug:'svc-a-'+suffix(),subscription_plan:'STARTER'}});
 const b=await db.team.create({data:{name:'Synthetic service B',slug:'svc-b-'+suffix(),subscription_plan:'STARTER'}});
 const [owner,member,foreign,platform]=await Promise.all([fixture(a,'OWNER'),fixture(a,'MEMBER'),fixture(b,'OWNER'),fixture(a,'PLATFORM_ADMIN')]);
 const navA=await db.navigationConfig.create({data:{team_id:a.id,structure:[]}});
 const navB=await db.navigationConfig.create({data:{team_id:b.id,structure:[]}});
 const audit=await db.systemActivity.create({data:{team_id:a.id,userId:owner.user.id,action:'SYNTHETIC_RETENTION_TEST',resource:'fixture',createdAt:new Date(0)}});
 const node=await db.contextNode.create({data:{summary:'Synthetic provenance sentinel'}});
 const codeData={userId:owner.user.id,clientId:'synthetic',redirectUri:'https://example.invalid',codeChallenge:'synthetic'};
 const expired=await db.oauth_Authorization_Codes.create({data:{...codeData,code:suffix(),expiresAt:new Date(Date.now()-60000)}});
 const used=await db.oauth_Authorization_Codes.create({data:{...codeData,code:suffix(),expiresAt:new Date(Date.now()+600000),used:true}});
 const valid=await db.oauth_Authorization_Codes.create({data:{...codeData,code:suffix(),expiresAt:new Date(Date.now()+600000)}});
 await db.dataRetentionPolicy.upsert({where:{model_name:'SystemActivity'},create:{model_name:'SystemActivity',retention_days:1,action:'DELETE'},update:{retention_days:1,action:'DELETE',enabled:true}});
 const anon=client();
 const cronPaths=[['GET','/api/cron/billing-lifecycle'],['GET','/api/cron/cache-reset'],['POST','/api/cron/cache-reset'],['GET','/api/cron/auto-followup'],['GET','/api/cron/data-retention'],['POST','/api/reports/scheduler/tick'],['POST','/api/workflows/scheduler/tick']];
 for(const [method,path] of cronPaths){
  for(const headers of [{},{authorization:'Bearer invalid-test-secret'},{'x-vercel-cron':'true'}]){
   const result=await anon(path,{method,headers});assert.equal(result.status,401,method+' '+path+' '+await result.text());
  }
 }
 // Query-string cron credentials and browser admin privilege alone never authorize jobs.
 assert.equal((await anon('/api/cron/auto-followup?secret='+encodeURIComponent(process.env.CRON_SECRET))).status,401);
 assert.equal((await platform.req('/api/cron/data-retention')).status,401);
 assert.ok(await db.oauth_Authorization_Codes.findUnique({where:{id:expired.id}}));
 assert.ok(await db.oauth_Authorization_Codes.findUnique({where:{id:used.id}}));
 for(const req of [anon,owner.req,platform.req]){
  assert.equal((await req('/api/fix-nav')).status,410);
  const res=await req('/api/synthesis/trigger',json('POST',{path:'/api/crm/leads/'+node.id,payload:{leadId:node.id,team_id:b.id}},{'x-synthesis-secret':'internal-secret'}));assert.equal(res.status,410);
 }
 assert.ok(await db.navigationConfig.findUnique({where:{id:navA.id}}));
 assert.ok(await db.navigationConfig.findUnique({where:{id:navB.id}}));
 assert.equal((await db.contextNode.findUnique({where:{id:node.id}})).summary,'Synthetic provenance sentinel');
 const teamPath='/api/teams/'+a.id;
 for(const [req,status] of [[anon,401],[member.req,403],[foreign.req,403],[owner.req,409],[platform.req,409]]){
  const result=await req(teamPath,{method:'DELETE'});assert.equal(result.status,status,await result.text());
 }
 assert.ok(await db.team.findUnique({where:{id:a.id}}));
 assert.equal((await db.users.findUnique({where:{id:owner.user.id}})).team_id,a.id);
 assert.ok(await db.systemActivity.findUnique({where:{id:audit.id}}));
 const headers={authorization:'Bearer '+process.env.CRON_SECRET};
 assert.equal((await anon('/api/cron/cache-reset',{method:'POST',headers})).status,200);
 const retained=await anon('/api/cron/data-retention',{headers});assert.equal(retained.status,409,await retained.clone().text());
 const result=await retained.json();assert.equal(result.policies_applied,0);assert.ok(result.policies_pending_review>=1);
 assert.equal(await db.oauth_Authorization_Codes.findUnique({where:{id:expired.id}}),null);
 assert.equal(await db.oauth_Authorization_Codes.findUnique({where:{id:used.id}}),null);
 assert.ok(await db.oauth_Authorization_Codes.findUnique({where:{id:valid.id}}));
 assert.ok(await db.systemActivity.findUnique({where:{id:audit.id}}));
 console.log('Service boundary HTTP: cron bearer enforcement, spoof/header/query denial, quarantined debug and untrusted synthesis, tenant purge deny and audit preservation, authorized ephemeral cleanup passed.');
}
main().catch(err=>{console.error(err);process.exitCode=1}).finally(()=>db.$disconnect());
