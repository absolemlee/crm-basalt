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
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:"Prompt A",slug:"prompt-a-"+suffix()}}),b=await db.team.create({data:{name:"Prompt B",slug:"prompt-b-"+suffix()}});
 const [owner,peer,admin,foreign,viewer]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id,"ADMIN"),fixture(b.id,"ADMIN"),fixture(a.id,"VIEWER")]);
 const [localBrand,remoteBrand]=await Promise.all([db.teamBrandIdentity.create({data:{team_id:a.id,company_name:"Local prompt brand",is_default:true}}),db.teamBrandIdentity.create({data:{team_id:b.id,company_name:"Foreign brand secret",is_default:true}})]);
 const [project,peerProject,remoteProject]=await Promise.all([db.boards.create({data:{v:1,title:"Local project name",description:"Local briefing",team_id:a.id,user:owner.user.id}}),db.boards.create({data:{v:1,title:"Peer project secret",description:"Peer",team_id:a.id,user:peer.user.id}}),db.boards.create({data:{v:1,title:"Foreign project secret",description:"Foreign",team_id:b.id,user:foreign.user.id}})]);
 const mk=(u,proj)=>db.crm_Leads.create({data:{lastName:"Synthetic lead",firstName:"No lead exposure",email:"private-"+suffix()+"@example.invalid",phone:"+15555550123",assigned_to:u.user.id,team_id:u.user.team_id,project:proj}});
 const [lead,peerLead,remoteLead,corrupt]=await Promise.all([mk(owner,project.id),mk(peer,peerProject.id),mk(foreign,remoteProject.id),mk(owner,remoteProject.id)]);
 const pool=(u,name)=>db.crm_Lead_Pools.create({data:{name,user:u.user.id,team_id:u.user.team_id,status:"ACTIVE",assigned_members:[]}});
 const [localPool,peerPool,remotePool,legacyPool]=await Promise.all([pool(owner,"Local audience name"),pool(peer,"Peer pool secret"),pool(foreign,"Foreign pool secret"),pool(owner,"Legacy pool")]);
 const compose="/api/outreach/prompt/compose",brand="/api/ai/generate-outreach-prompt",voice="/api/crm/prompt/generate",profile="/api/profile/outreach-prompt",draft="/api/outreach/drafts";
 await expect(client(),compose,"POST",{},401);await expect(viewer.req,compose,"POST",{},401);
 await expect(owner.req,compose,"POST",{projectId:remoteProject.id},404);await expect(owner.req,compose,"POST",{projectId:peerProject.id},404);
 await expect(owner.req,compose,"POST",{leadId:remoteLead.id},404);await expect(owner.req,compose,"POST",{leadId:peerLead.id},404);await expect(owner.req,compose,"POST",{leadId:corrupt.id},404);
 await expect(owner.req,compose,"POST",{leadId:lead.id,projectId:peerProject.id},409);
 await expect(owner.req,compose,"POST",{leadId:lead.id},403,{"sec-fetch-site":"cross-site"});
 const prompt=await(await expect(owner.req,compose,"POST",{leadId:lead.id,goalKeywords:"Introduce services",personaName:"Unverified spoof"},200)).json();
 assert.equal(prompt.mode,"local-template");assert.match(prompt.prompt,/Local project name/);assert.match(prompt.prompt,/Local briefing/);assert.ok(!/private-|15555550123|Unverified spoof|No lead exposure/.test(prompt.prompt));
 await expect(owner.req,brand,"POST",{brandId:remoteBrand.id},404);await expect(owner.req,brand,"POST",{poolId:peerPool.id},404);await expect(owner.req,brand,"POST",{poolId:remotePool.id},404);
 const branded=await(await expect(owner.req,brand,"POST",{brandId:localBrand.id,poolId:localPool.id,listContext:{name:"Injected secret"},senderName:"Impersonation",leadCount:500},200)).json();
 assert.match(branded.prompt,/Local prompt brand/);assert.match(branded.prompt,/Local audience name/);assert.ok(!/Injected secret|Impersonation|500/.test(branded.prompt));
 await expect(owner.req,voice,"POST",{leadId:remoteLead.id},404);
 const v=await(await expect(owner.req,voice,"POST",{leadId:lead.id,roleKey:"sales_agent",language:"Spanish"},200)).json();
 assert.match(v.prompt,/Spanish/);assert.ok(!/private-|15555550123/.test(v.prompt));
 const localVoice="/api/crm/leads/"+lead.id+"/voice-prompt";
 await expect(peer.req,localVoice,"POST",{prompt:"No"},404);await expect(owner.req,localVoice,"POST",{prompt:"No"},403,{"sec-fetch-site":"cross-site"});
 await expect(owner.req,localVoice,"POST",{prompt:"Manual voice instruction"},200);assert.equal((await db.crm_Leads.findUnique({where:{id:lead.id}})).voice_prompt_override,"Manual voice instruction");
 await expect(owner.req,"/api/crm/leads/"+corrupt.id+"/voice-prompt","POST",{prompt:"No"},404);
 await expect(owner.req,profile,"POST",{promptText:"Personal private prompt"},200);assert.equal((await(await expect(owner.req,profile,"GET",null,200)).json()).promptText,"Personal private prompt");
 assert.notEqual((await(await expect(peer.req,profile,"GET",null,200)).json()).promptText,"Personal private prompt");
 await expect(owner.req,profile,"POST",{promptText:"No"},403,{"sec-fetch-site":"cross-site"});
 const state={useEmail:true,active:1,promptOverride:"Inert <placeholder>",selectedBrandId:localBrand.id,voiceAgentId:"unverified transport",testEmailRecipients:"test@example.invalid",unknown:"not retained"};
 await expect(owner.req,draft,"POST",{poolId:remotePool.id,state},404);await expect(owner.req,draft,"POST",{poolId:peerPool.id,state},404);await expect(owner.req,draft,"POST",{poolId:localPool.id,state:{...state,selectedBrandId:remoteBrand.id}},404);
 const saved=await(await expect(owner.req,draft,"POST",{poolId:localPool.id,name:"Own draft",state},200)).json();
 const d=await(await expect(owner.req,draft+"?poolId="+localPool.id,"GET",null,200)).json();
 assert.equal(d.draft.id,saved.draft.id);assert.equal(d.draft.state.promptOverride,"Inert <placeholder>");assert.ok(!JSON.stringify(d).includes("unverified transport")&&!JSON.stringify(d).includes("test@example.invalid")&&!JSON.stringify(d).includes("not retained"));
 await expect(peer.req,draft+"?poolId="+localPool.id,"GET",null,404);
 assert.equal((await(await expect(admin.req,draft+"?poolId="+localPool.id,"GET",null,200)).json()).draft,null);
 await expect(owner.req,draft,"POST",{poolId:localPool.id,state},403,{"sec-fetch-site":"cross-site"});
 await db.crm_Outreach_Drafts.create({data:{user_id:owner.user.id,pool_id:legacyPool.id,state:{secret:"Legacy draft"},name:"Legacy"}});
 assert.equal((await(await expect(owner.req,draft+"?poolId="+legacyPool.id,"GET",null,200)).json()).draft,null);
 await expect(owner.req,draft,"POST",{poolId:legacyPool.id,state},409);
 await db.crm_Lead_Pools.update({where:{id:localPool.id},data:{user:peer.user.id}});
 await expect(owner.req,draft+"?poolId="+localPool.id,"GET",null,404);
 await expect(owner.req,draft+"?poolId="+localPool.id,"DELETE",null,404);
 await db.crm_Lead_Pools.update({where:{id:localPool.id},data:{user:owner.user.id}});
 await expect(owner.req,draft+"?poolId="+localPool.id,"DELETE",null,200);assert.equal((await(await expect(owner.req,draft+"?poolId="+localPool.id,"GET",null,200)).json()).draft,null);
 const services=await db.systemServices.count({where:{name:"basaltecho"}});
 await expect(owner.req,"/api/crm/prompt/push","POST",{prompt:"No",meta:{secret:"No"}},409,{"x-wallet":"spoof"});
 assert.equal(await db.systemServices.count({where:{name:"basaltecho"}}),services);
 await expect(owner.req,"/api/outreach/enhance","POST",{type:"prompt",content:"No external"},409);
 await expect(owner.req,"/api/ai/enhance-email","POST",{message:"No external"},409);
 await db.users.update({where:{id:owner.user.id},data:{session_version:{increment:1}}});
 await expect(owner.req,profile,"GET",null,401);await expect(owner.req,compose,"POST",{},401);await expect(owner.req,draft+"?poolId="+localPool.id,"GET",null,401);
 console.log("Scoped local prompt context, local profile and voice persistence, owner-only pool drafts with current access and legacy denial, no external AI or global wallet forwarding.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
