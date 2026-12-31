// Real Next route and Mongo reads, isolated synthetic fixtures only.
// Run AFTER the inherited phase6-interaction-smoke (which expects three receipts).
const assert = require('node:assert/strict');
const { PrismaClient } = require('@prisma/client');
const { randomBytes, randomUUID, createHash } = require('node:crypto');
const bcrypt = require('bcryptjs');
const { enrolled, mfaCode } = require('./privileged-fixture.cjs');
const db = new PrismaClient(), base = 'http://127.0.0.1:3000';
const suffix = () => randomBytes(8).toString('hex');
const source = 'appgprj_6b2fc93fc42481918abb3a08a585df4f';
const path = id => '/api/uoc/conversations/' + id;
function client() {
  const jar = new Map();
  return async function request(url) {
    const headers = new Headers();
    if (jar.size) headers.set('cookie', [...jar].map(([k,v])=>k+'='+v).join('; '));
    return fetchWithCookies(base+url, {headers}, jar);
  };
}
async function fetchWithCookies(url, options, jar) {
  const res = await fetch(url, {...options, redirect:'manual', signal:AbortSignal.timeout(120000)});
  for (const cookie of res.headers.getSetCookie()) {
    const pair=cookie.split(';')[0], i=pair.indexOf('=');
    if (pair.slice(i+1)) jar.set(pair.slice(0,i),pair.slice(i+1));
    else jar.delete(pair.slice(0,i));
  }
  return res;
}
async function fixture(team,role) {
  const password=suffix()+suffix();
  const user=await db.users.create({data:{email:'phase6-conv-'+suffix()+'@example.invalid',name:'Synthetic '+role,
    password:await bcrypt.hash(createHash('sha256').update(password).digest('hex'),12),
    userStatus:'ACTIVE',team_id:team.id,team_role:role,termsAccepted:true,mustChangePassword:false,...enrolled(role)}});
  const jar=new Map();
  async function req(url, opts={}) {
    const headers=new Headers(opts.headers);
    if(jar.size) headers.set('cookie',[...jar].map(([k,v])=>k+'='+v).join('; '));
    return fetchWithCookies(base+url,{...opts,headers},jar);
  }
  const csrf=await(await req('/api/auth/csrf')).json();
  const login=await req('/api/auth/callback/credentials',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({csrfToken:csrf.csrfToken,email:user.email,password,mfaCode:await mfaCode(user),callbackUrl:base+'/sign-in',json:'true'})});
  assert.ok(login.status<400);
  assert.equal((await(await req('/api/auth/session')).json()).user?.id,user.id);
  return {user,req};
}
async function expect(req,url,status,accepted=[]) {
  const res=await req(url);
  assert.ok([status,...accepted].includes(res.status),'unexpected '+res.status+' '+url.split('?')[0]);
  assert.match(res.headers.get('cache-control')||'',/no-store/);
  const data=await res.json();
  if(res.status!==200) assert.ok(!('items' in data)&&!('case_id' in data)&&!('next_cursor' in data));
  return data;
}
async function main() {
  assert.equal(process.env.DATABASE_URL,'mongodb://mongo:27017/uoc_dev?replicaSet=uocdev');
  assert.match(process.env.UOC_INTERACTION_RETENTION_DAYS||'',/^[1-9][0-9]*$/);
  const a=await db.team.create({data:{name:'Conversation A',slug:'conv-a-'+suffix()}});
  const b=await db.team.create({data:{name:'Conversation B',slug:'conv-b-'+suffix()}});
  const [owner,other,admin,foreign,viewer]=await Promise.all([fixture(a,'MEMBER'),fixture(a,'MEMBER'),fixture(a,'ADMIN'),fixture(b,'ADMIN'),fixture(a,'VIEWER')]);
  const c=await db.crm_Cases.create({data:{case_number:'CONV-'+suffix(),subject:'Sensitive case subject',description:'Sensitive case description',team_id:a.id,createdBy:admin.user.id,assigned_to:owner.user.id}});
  const peer=await db.crm_Cases.create({data:{case_number:'CONV-'+suffix(),subject:'Peer case',team_id:a.id,createdBy:other.user.id,assigned_to:other.user.id}});
  const outsider=await db.crm_Cases.create({data:{case_number:'CONV-'+suffix(),subject:'Foreign case',team_id:b.id,createdBy:foreign.user.id,assigned_to:foreign.user.id}});
  const agent=await db.uocAgent.create({data:{owner_id:admin.user.id,home_team_id:a.id,kind:'RECEPTION',status:'ACTIVE',revision:1}});
  const bAgent=await db.uocAgent.create({data:{owner_id:foreign.user.id,home_team_id:b.id,kind:'RECEPTION',status:'ACTIVE',revision:1}});
  const when=new Date(Date.now()-120000);
  async function receipt(team,caseRow,agentRow,at=when) {
    return db.uocReceptionReceipt.create({data:{source_id:source,request_id:randomUUID(),subject_ref:'a'.repeat(64),payload_hash:'b'.repeat(64),route:'service',context:'general',
      team_id:team.id,case_id:caseRow.id,case_ref:caseRow.case_number,agent_id:agentRow.id,approved_at:at}});
  }
  async function event(r,overrides={}) {
    return db.uocInteraction.create({data:{team_id:r.team_id,case_id:r.case_id,agent_id:r.agent_id,source_kind:'MAMEYAL_RECEPTION',source_record_id:r.id,
      occurred_at:r.approved_at,channel:'WEB',direction:'INBOUND',...overrides}});
  }
  const r1=await receipt(a,c,agent),r2=await receipt(a,c,agent),r3=await receipt(a,c,agent);
  const first=await event(r1),second=await event(r2),third=await event(r3);
  const visible=[first,second,third].map(e=>e.id).sort().reverse();
  // Explicitly correlated historical records only: shared pseudonym across cases
  // and even a corrupt index referring to another team's receipt cannot leak.
  const foreignReceipt=await receipt(b,outsider,bAgent);
  const foreignEvent=await event(foreignReceipt);
  const foreignCorrupt=await event(foreignReceipt,{team_id:a.id,case_id:c.id,agent_id:agent.id});
  const peerReceipt=await receipt(a,peer,agent);
  const peerEvent=await event(peerReceipt);
  const red=await receipt(a,c,agent,new Date(Date.now()-10000));
  const redacted=await event(red,{redacted_at:new Date()});
  const revoked=await event(await receipt(a,c,agent),{consent_revoked_at:new Date()});
  const deadReceipt=await receipt(a,c,agent);
  const dead=await event(deadReceipt);await db.uocReceptionReceipt.delete({where:{id:deadReceipt.id}});
  const unknown=await event(await receipt(a,c,agent),{source_kind:'UNREVIEWED'});
  const expired=await event(await receipt(a,c,agent,new Date(Date.now()-4000*86400000)));
  const future=await event(await receipt(a,c,agent,new Date(Date.now()+86400000)));
  const badDirection=await event(await receipt(a,c,agent),{direction:'OUTBOUND'});

  await expect(client(),path(c.id),401);
  await expect(viewer.req,path(c.id),403);
  await expect(owner.req,path(peer.id),404);
  await expect(foreign.req,path(c.id),404);
  await expect(admin.req,path(outsider.id),404);
  await expect(other.req,path(c.id),404);
  await expect(owner.req,path(c.id)+'?limit=51',400);
  await expect(owner.req,path(c.id)+'?limit=1&limit=2',400);
  await expect(owner.req,path(c.id)+'?team_id='+b.id,400);

  let all=[],cursor=null,steps=0,issued=null;
  do {
    const data=await expect(owner.req,path(c.id)+'?limit=1'+(cursor?'&cursor='+encodeURIComponent(cursor):''),200);
    assert.equal(data.case_id,c.id);assert.ok(data.items.length<=1);
    for(const item of data.items) {
      assert.deepEqual(Object.keys(item).sort(),['channel','direction','id','occurred_at','source_kind']);
      assert.equal(item.channel,'WEB');assert.equal(item.direction,'INBOUND');assert.equal(item.source_kind,'MAMEYAL_RECEPTION');
      all.push(item.id);
    }
    cursor=data.next_cursor;if(cursor&&!issued)issued=cursor;
    assert.ok(++steps<=15,'Unbounded or circular pagination');
  } while(cursor);
  assert.deepEqual(all,visible);
  assert.ok(issued&&/^[A-Za-z0-9_-]+$/.test(issued));
  const wrongChar=issued[0]==='A'?'B':'A';
  await expect(owner.req,path(c.id)+'?cursor='+wrongChar+issued.slice(1),400);
  await expect(admin.req,path(c.id)+'?cursor='+issued,400);
  await expect(admin.req,path(peer.id)+'?cursor='+issued,400);
  const adminRead=await expect(admin.req,path(c.id),200);
  assert.deepEqual(adminRead.items.map(x=>x.id),visible);
  for(const forbidden of [r1.id,r2.id,r3.id,foreignEvent.id,foreignCorrupt.id,peerEvent.id,redacted.id,revoked.id,dead.id,unknown.id,
    expired.id,future.id,badDirection.id,'Sensitive case','a'.repeat(64),'b'.repeat(64)]) {
    assert.ok(!JSON.stringify(adminRead).includes(forbidden),'Private source metadata leaked');
  }

  // Source deletion and reassignment revoke visibility on the next request.
  await db.uocReceptionReceipt.delete({where:{id:r2.id}});
  assert.deepEqual((await expect(owner.req,path(c.id),200)).items.map(x=>x.id),visible.filter(id=>id!==second.id));
  await db.crm_Cases.update({where:{id:c.id},data:{assigned_to:other.user.id}});
  await expect(owner.req,path(c.id),404);
  assert.equal((await expect(other.req,path(c.id),200)).items.length,2);
  await db.users.update({where:{id:other.user.id},data:{userStatus:'INACTIVE'}});
  const revokedRead=await other.req(path(c.id));
  assert.ok([401,403,404].includes(revokedRead.status));
  const audit=await db.systemActivity.findMany({where:{userId:owner.user.id,team_id:a.id,resource:'UocInteraction',action:'UOC_CONVERSATION_READ'}});
  assert.ok(audit.length>=3);for(const row of audit) assert.ok(!row.details&&!row.ipAddress&&!row.userAgent);
  console.log('Phase 6 conversation PASS: explicit case ACL, tenant/source provenance, opaque bounded pagination, per-read revocation, retention/redaction and minimized audit');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
