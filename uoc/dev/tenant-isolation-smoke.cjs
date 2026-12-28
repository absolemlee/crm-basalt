const {enrolled,mfaCode}=require('./privileged-fixture.cjs');
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const { randomBytes, createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const db = new PrismaClient();
const base = 'http://127.0.0.1:3000';
const suffix = () => randomBytes(8).toString('hex');
const json = (method, body) => ({ method, headers: {'content-type':'application/json'}, body: JSON.stringify(body) });
function client() {
  const cookies = new Map();
  return async function request(path, opts = {}) {
    const headers = new Headers(opts.headers);
    headers.set('cookie', [...cookies].map(([k,v]) => k + '=' + v).join('; '));
    const result = await fetch(base + path, {...opts, headers, redirect:'manual', signal:AbortSignal.timeout(120000)});
    for (const cookie of result.headers.getSetCookie()) {
      const pair = cookie.split(';')[0]; const i = pair.indexOf('=');
      cookies.set(pair.slice(0,i), pair.slice(i+1));
    }
    return result;
  };
}
async function fixture(team, role = 'MEMBER') {
  const password = suffix() + suffix();
  const user = await db.users.create({data:{email:'uoc-phase3-' + suffix() + '@example.invalid', name:'Synthetic ' + role,
    password:await bcrypt.hash(createHash('sha256').update(password).digest('hex'),12),
    userStatus:'ACTIVE',team_id:team.id,team_role:role,termsAccepted:true,...enrolled(role)}});
  const req = client();
  const csrf = await (await req('/api/auth/csrf')).json();
  const login = await req('/api/auth/callback/credentials',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({csrfToken:csrf.csrfToken,email:user.email,password,mfaCode:await mfaCode(user),callbackUrl:base+'/sign-in',json:'true'})});
  assert.ok(login.status < 400);
  assert.equal((await (await req('/api/auth/session')).json()).user?.id,user.id);
  return { user, req };
}
async function main() {
  assert.match(process.env.DATABASE_URL || '', /^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
  const a = await db.team.create({data:{name:'Synthetic A',slug:'uoc-a-'+suffix()}});
  const b = await db.team.create({data:{name:'Synthetic B',slug:'uoc-b-'+suffix()}});
  const [member, peer, foreign, viewer, admin] = await Promise.all([
    fixture(a), fixture(a), fixture(b), fixture(a,'VIEWER'), fixture(a,'ADMIN')
  ]);
  const [ownLead, peerLead, foreignLead] = await Promise.all([member,peer,foreign].map(x =>
    db.crm_Leads.create({data:{lastName:'Synthetic '+suffix(),team_id:x.user.team_id,assigned_to:x.user.id}})));
  const foreignContact = await db.crm_Contacts.create({data:{last_name:'Foreign synthetic',team_id:b.id,createdBy:foreign.user.id,email:'foreign-'+suffix()+'@example.invalid'}});
  const peerContact = await db.crm_Contacts.create({data:{last_name:'Peer synthetic',team_id:a.id,createdBy:peer.user.id}});
  const ownContact = await db.crm_Contacts.create({data:{last_name:'Own synthetic',team_id:a.id,createdBy:member.user.id}});
  const anonymous = client();
  assert.equal((await anonymous('/api/crm/leads/list',json('POST',{ids:[foreignLead.id]}))).status,401);
  const get = await member.req('/api/crm/leads/list');
  assert.equal(get.status,200);
  assert.deepEqual((await get.json()).map(x=>x.id),[ownLead.id]);
  const lookup = await member.req('/api/crm/leads/list',json('POST',{ids:[ownLead.id,peerLead.id,foreignLead.id]}));
  assert.equal(lookup.status,200);
  assert.deepEqual((await lookup.json()).map(x=>x.id),[ownLead.id]);
  const miss = await member.req('/api/crm/leads/list',json('POST',{ids:[foreignLead.id]}));
  assert.equal(miss.status,200); assert.deepEqual(await miss.json(),[]);
  const adminLookup = await admin.req('/api/crm/leads/list',json('POST',{ids:[ownLead.id,peerLead.id,foreignLead.id]}));
  assert.equal(adminLookup.status,200);
  assert.deepEqual(new Set((await adminLookup.json()).map(x=>x.id)),new Set([ownLead.id,peerLead.id]));
  assert.equal((await member.req('/api/crm/contacts/'+foreignContact.id,{method:'DELETE'})).status,404);
  assert.equal((await member.req('/api/crm/contacts/'+peerContact.id,{method:'DELETE'})).status,404);
  assert.equal((await viewer.req('/api/crm/contacts/'+ownContact.id,{method:'DELETE'})).status,403);
  assert.equal((await member.req('/api/crm/contacts',json('PUT',{id:foreignContact.id,last_name:'Unauthorized change'}))).status,404);
  assert.equal((await member.req('/api/crm/contacts',json('POST',{last_name:'Invalid linked user',assigned_to:foreign.user.id}))).status,400);
  assert.equal((await viewer.req('/api/crm/contacts',json('POST',{last_name:'Read-only'}))).status,403);
  assert.equal((await member.req('/api/crm/contacts',json('PUT',{id:ownContact.id,last_name:'Authorized change',status:true}))).status,200);
  assert.equal((await db.crm_Contacts.findUnique({where:{id:foreignContact.id}})).last_name,'Foreign synthetic');
  assert.ok(await db.crm_Contacts.findUnique({where:{id:peerContact.id}}));
  assert.equal((await db.crm_Contacts.findUnique({where:{id:ownContact.id}})).last_name,'Authorized change');
  assert.equal((await member.req('/api/crm/contacts/'+ownContact.id,{method:'DELETE'})).status,200);
  assert.equal(await db.crm_Contacts.findUnique({where:{id:ownContact.id}}),null);
  await db.users.update({where:{id:member.user.id},data:{userStatus:'INACTIVE'}});
  assert.equal((await member.req('/api/crm/leads/list')).status,401);
  console.log('Synthetic two-tenant lead/contact authorization, role, ownership, foreign-link and inactive-user checks passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
