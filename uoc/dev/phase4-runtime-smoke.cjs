const {enrolled,mfaCode}=require('./privileged-fixture.cjs');
const {PrismaClient}=require('@prisma/client');
const bcrypt=require('bcryptjs');
const {randomBytes,randomUUID,createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const db=new PrismaClient(), base='http://127.0.0.1:3000';
const suffix=()=>randomBytes(8).toString('hex');
function client(){
  const cookies=new Map();
  return async(path,opts={})=>{
    const headers=new Headers(opts.headers);
    headers.set('cookie',[...cookies].map(([k,v])=>k+'='+v).join('; '));
    const result=await fetch(base+path,{...opts,headers,redirect:'manual',signal:AbortSignal.timeout(120000)});
    for(const c of result.headers.getSetCookie()){const pair=c.split(';')[0];const i=pair.indexOf('=');cookies.set(pair.slice(0,i),pair.slice(i+1));}
    return result;
  };
}
async function fixture(team,role){
  const password=suffix()+suffix();
  const user=await db.users.create({data:{email:'uoc-agent-'+suffix()+'@example.invalid',name:'Synthetic '+role,password:await bcrypt.hash(createHash('sha256').update(password).digest('hex'),12),userStatus:'ACTIVE',team_id:team.id,team_role:role,termsAccepted:true,...enrolled(role)}});
  const req=client(),csrf=await(await req('/api/auth/csrf')).json();
  const login=await req('/api/auth/callback/credentials',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrfToken:csrf.csrfToken,email:user.email,password,mfaCode:await mfaCode(user),callbackUrl:base+'/sign-in',json:'true'})});
  assert.ok(login.status<400);
  assert.equal((await(await req('/api/auth/session')).json()).user?.id,user.id);
  return {user,req};
}
const call=async(actor,body)=>{
  const r=await actor.req('/api/uoc/agents',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  return {status:r.status,body:await r.json()};
};
async function expect(actor,body,status){
  const result=await call(actor,body);
  assert.equal(result.status,status,JSON.stringify({op:body.op,body:result.body}));
  return result.body;
}
async function main(){
  assert.equal(process.env.DATABASE_URL,'mongodb://mongo:27017/uoc_dev?replicaSet=uocdev');
  const a=await db.team.create({data:{name:'Agent A',slug:'agent-a-'+suffix()}});
  const b=await db.team.create({data:{name:'Agent B',slug:'agent-b-'+suffix()}});
  const [owner,delegate,approver,foreign,viewer]=await Promise.all([fixture(a,'ADMIN'),fixture(a,'MEMBER'),fixture(a,'ADMIN'),fixture(b,'ADMIN'),fixture(a,'VIEWER')]);
  const local=await db.crm_Leads.create({data:{lastName:'Agent local',team_id:a.id,assigned_to:delegate.user.id}});
  const other=await db.crm_Leads.create({data:{lastName:'Agent foreign',team_id:b.id,assigned_to:foreign.user.id}});
  const unassigned=await db.crm_Leads.create({data:{lastName:'Agent unassigned',team_id:a.id}});
  const create={op:'create',kind:'PERSONAL'};
  await expect({req:client()},create,401);await expect(viewer,create,403);
  await expect(owner,{...create,owner_id:foreign.user.id},400);
  const agent=(await expect(owner,create,201)).agent;
  const independent=(await expect(owner,{op:'create',kind:'RECEPTION'},201)).agent;
  assert.notEqual(agent.id,independent.id);assert.equal(agent.status,'DISABLED');
  const transition={op:'transition',agent_id:agent.id,status:'ACTIVE'};
  await expect(delegate,transition,403);await expect(foreign,transition,403);
  await expect(owner,transition,200);
  const grant={op:'grant',agent_id:agent.id,actor_id:delegate.user.id,resource_id:local.id,capability:'synthetic.echo',version:1,ttl_seconds:3600};
  await expect(owner,{...grant,actor_id:foreign.user.id},403);
  await expect(owner,{...grant,resource_id:other.id},403);
  await expect(owner,{...grant,resource_id:unassigned.id},403);
  await expect(owner,{...grant,capability:'unknown'},403);
  await expect(delegate,grant,403);
  const g=(await expect(owner,grant,201)).grant;
  const marker='REDACTED-'+suffix();
  const invoke={op:'invoke',agent_id:agent.id,resource_id:local.id,capability:'synthetic.echo',version:1,request_id:randomUUID(),input:{text:marker}};
  await expect(owner,invoke,403);await expect(foreign,invoke,403);
  await expect(delegate,{...invoke,agent_id:independent.id},403);
  await expect(delegate,{...invoke,resource_id:other.id},403);
  await expect(delegate,{...invoke,version:2},403);
  await expect(delegate,{...invoke,input:{text:'x',success:true}},403);
  const concurrent=await Promise.all([call(delegate,invoke),call(delegate,invoke)]);
  assert.equal(concurrent.filter(r=>r.status===200).length,1,JSON.stringify(concurrent));
  assert.equal(concurrent.filter(r=>[409,503].includes(r.status)).length,1);
  assert.equal(concurrent.find(r=>r.status===200).body.output.text,marker);
  await expect(delegate,invoke,409);
  const reviewed='synthetic.reviewed.echo';
  const reviewGrant=(await expect(owner,{...grant,capability:reviewed},201)).grant;
  const request={...invoke,capability:reviewed,request_id:randomUUID()};
  await expect(delegate,request,403);
  await expect(delegate,{...request,op:'propose'},202);
  await expect(delegate,request,403);
  const approval={...request,op:'approve',actor_id:delegate.user.id};
  await expect(delegate,approval,403);await expect(foreign,approval,403);
  await expect(approver,{...approval,input:{text:'altered'}},403);
  await expect(approver,approval,200);
  await expect(delegate,{...request,input:{text:'altered'}},403);
  await expect(delegate,request,200);
  await expect(delegate,request,403);
  const stale={...request,request_id:randomUUID()};
  await expect(delegate,{...stale,op:'propose'},202);
  await expect(owner,{op:'revoke',agent_id:agent.id,grant_id:reviewGrant.id},200);
  await expect(owner,{...grant,capability:reviewed},201);
  await expect(approver,{...stale,op:'approve',actor_id:delegate.user.id},403);
  // Explicit cross-organization enrollment requires owner and target admin.
  await expect(owner,{op:'transition',agent_id:independent.id,status:'ACTIVE'},200);
  const invite={op:'invite',agent_id:independent.id,target_team_id:b.id};
  await expect(delegate,invite,403);
  const invitation=await expect(owner,invite,201);
  const accept={op:'accept',agent_id:independent.id,token:invitation.token};
  await expect(delegate,accept,403);await expect(foreign,{...accept,token:'a'.repeat(64)},403);
  const crossGrant={...grant,agent_id:independent.id,actor_id:foreign.user.id,resource_id:other.id};
  const crossInvoke={...invoke,agent_id:independent.id,resource_id:other.id,request_id:randomUUID()};
  await expect(foreign,crossGrant,403);
  await expect(foreign,accept,200);
  await expect(foreign,accept,403);
  await expect(owner,crossGrant,403);
  await expect(foreign,{...crossGrant,resource_id:local.id},403);
  await expect(foreign,crossInvoke,403);
  await expect(foreign,crossGrant,201);
  await expect(foreign,crossInvoke,200);
  await expect(owner,{op:'leave',agent_id:independent.id,target_team_id:b.id},200);
  await expect(foreign,{...crossInvoke,request_id:randomUUID()},403);
  const again=await expect(owner,invite,201);
  await expect(foreign,{...accept,token:again.token},200);
  await expect(foreign,{...crossInvoke,request_id:randomUUID()},403);
  await expect(foreign,{op:'leave',agent_id:independent.id,target_team_id:b.id},200);
  // Re-check resource scope and owner identity, not just the stored grant.
  await db.crm_Leads.update({where:{id:local.id},data:{assigned_to:approver.user.id}});
  await expect(delegate,{...invoke,request_id:randomUUID()},403);
  await db.crm_Leads.update({where:{id:local.id},data:{assigned_to:delegate.user.id}});
  await expect(owner,{op:'revoke',agent_id:agent.id,grant_id:g.id},200);
  await expect(delegate,{...invoke,request_id:randomUUID()},403);
  const expired=(await expect(owner,grant,201)).grant;
  await db.uocAgentGrant.update({where:{id:expired.id},data:{expires_at:new Date(Date.now()-1000)}});
  await expect(delegate,{...invoke,request_id:randomUUID()},403);
  await expect(owner,grant,201);
  await expect(owner,{...transition,status:'DISABLED'},200);
  await expect(delegate,{...invoke,request_id:randomUUID()},403);
  await expect(owner,transition,200);
  await expect(delegate,{...invoke,request_id:randomUUID()},403);
  await expect(owner,{...transition,status:'REVOKED'},200);
  await expect(owner,transition,403);
  const receipts=await db.uocAgentInvocation.findMany({where:{agent_id:agent.id,team_id:a.id}});
  assert.equal(receipts.filter(x=>x.status==='SUCCEEDED').length,2);
  const events=await db.uocAgentAudit.findMany({where:{agent_id:agent.id,team_id:a.id}});
  for(const decision of ['AUTHORIZED','DENIED','APPROVED','STARTED','SUCCEEDED'])assert.ok(events.some(x=>x.decision===decision),decision);
  assert.equal(events.filter(x=>x.actor_id===delegate.user.id&&x.decision==='SUCCEEDED').length,2);
  assert.ok(!JSON.stringify(events).includes(marker));assert.ok(!JSON.stringify(receipts).includes(marker));
  assert.equal((await db.crm_Leads.findUnique({where:{id:other.id}})).lastName,'Agent foreign');
  console.log('Phase 4 authenticated Mongo: lifecycle, delegation, actor/resource scope, strict registry, approval binding, replay, revocation, expiry and redacted audit and two-party cross-organization enrollment PASS');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
