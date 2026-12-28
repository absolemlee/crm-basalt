const assert=require('node:assert/strict');
const {PrismaClient}=require('@prisma/client');
const {createHash,randomBytes}=require('node:crypto');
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
const {changeLeadStage,knownContact,knownAccount}=require('../../lib/lead-conversion.ts');
const {ensureLeadAndAccountForCandidate}=require('../../actions/crm/ensure-pipeline.ts');
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:'Conversion A',slug:'conv-a-'+suffix()}}),b=await db.team.create({data:{name:'Conversion B',slug:'conv-b-'+suffix()}});
 const [owner,peer,admin,foreign,viewer]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id,'ADMIN'),fixture(b.id),fixture(a.id,'VIEWER')]);
 const actor=await resolveMailboxActor(owner.user.id);assert.ok(actor);
 const other=await resolveMailboxActor(foreign.user.id);assert.ok(other);
 const person=async(user,team,extra={})=>db.crm_Leads.create({data:{lastName:'Synthetic lead conversion',email:email(),team_id:team,assigned_to:user,...extra}});
 const [peerLead,foreignLead]=await Promise.all([person(peer.user.id,a.id),person(foreign.user.id,b.id)]);
 const [localAccount,peerAccount,foreignAccount]=await Promise.all([
  db.crm_Accounts.create({data:{v:1,name:'Local account',team_id:a.id,assigned_to:owner.user.id}}),
  db.crm_Accounts.create({data:{v:1,name:'Peer account',team_id:a.id,assigned_to:peer.user.id}}),
  db.crm_Accounts.create({data:{v:1,name:'Foreign account',team_id:b.id,assigned_to:foreign.user.id}})
 ]);
 const board=await db.boards.create({data:{v:1,title:'Local board',description:'Synthetic',team_id:a.id,user:owner.user.id}});
 const foreignBoard=await db.boards.create({data:{v:1,title:'Foreign board',description:'Synthetic',team_id:b.id,user:foreign.user.id}});
 const body={first_name:'Synthetic',last_name:'Lead',email:email(),accountIDs:localAccount.id,project:board.id};
 const root='/api/crm/leads';
 await expect(client(),root,'POST',body,401);
 await expect(viewer.req,root,'POST',body,401);
 await expect(owner.req,root,'POST',body,403,{'sec-fetch-site':'cross-site'});
 for(const ext of [{assigned_to:foreign.user.id},{assigned_to:peer.user.id},{accountIDs:foreignAccount.id},{accountIDs:peerAccount.id},{project:foreignBoard.id}]){
  await expect(owner.req,root,'POST',{...body,...ext},403);
 }
 let r=await expect(owner.req,root,'POST',body,200);const lead=(await r.json()).newLead,id=lead.id;
 assert.equal(lead.team_id,a.id);assert.equal(lead.assigned_to,owner.user.id);assert.equal(lead.accountsIDs,localAccount.id);
 let contact=await db.crm_Contacts.findFirst({where:{team_id:a.id,tags:{has:'leadId:'+id}}});
 assert.ok(contact);assert.equal(contact.accountsIDs,localAccount.id);assert.equal(contact.createdBy,owner.user.id);assert.ok(contact.tags.includes('projectId:'+board.id));
 const cid=contact.id;
 const foreignTag=await db.crm_Contacts.create({data:{last_name:'Foreign tag',team_id:b.id,assigned_to:foreign.user.id,tags:['leadId:'+id],accountsIDs:foreignAccount.id}});
 await db.crm_Contacts.update({where:{id:cid},data:{opt_out:true,email_unsubscribed:true}});
 await expect(owner.req,root,'PUT',{id,firstName:'Updated',company:'Same tenant',accountIDs:localAccount.id},200);
 contact=await db.crm_Contacts.findUnique({where:{id:cid}});assert.equal(contact.first_name,'Updated');assert.equal(contact.opt_out,true);assert.equal(contact.email_unsubscribed,true);
 assert.equal((await db.crm_Contacts.findUnique({where:{id:foreignTag.id}})).last_name,'Foreign tag');
 for(const ext of [{assigned_to:peer.user.id},{assigned_to:foreign.user.id},{accountIDs:foreignAccount.id},{project:foreignBoard.id}]){
  await expect(owner.req,root,'PUT',{id,...ext},403);
 }
 await expect(owner.req,root,'PUT',{id:peerLead.id,firstName:'Denied'},404);
 await expect(admin.req,root,'PUT',{id:foreignLead.id,firstName:'Denied'},404);
 const peerDuplicate=await expect(owner.req,root,'POST',{...body,email:peerLead.email},409);assert.equal((await peerDuplicate.json()).leadId,undefined);
 const dupe=await expect(owner.req,root,'POST',{...body,email:body.email.toUpperCase()},409);assert.equal((await dupe.json()).leadId,id);
 assert.equal(await db.crm_Leads.count({where:{team_id:a.id,email:body.email}}),1);
 assert.equal(await db.crm_Contacts.count({where:{team_id:a.id,tags:{has:'leadId:'+id}}}),1);
 await assert.rejects(()=>changeLeadStage(other,id,'Closed'),/Lead not found/);
 await assert.rejects(()=>changeLeadStage(actor,peerLead.id,'Closed'),/Lead not found/);
 await assert.rejects(()=>changeLeadStage(actor,id,'FAKE'),/Invalid pipeline stage/);
 const orphan=await person(owner.user.id,a.id,{pipeline_stage:'Identify',opt_out:true});
 const foreignPool=await db.crm_Lead_Pools.create({data:{name:'Foreign label',team_id:b.id,user:foreign.user.id}});
 const localPool=await db.crm_Lead_Pools.create({data:{name:'Local label',team_id:a.id,user:owner.user.id}});
 await db.crm_Lead_Pools_Leads.createMany({data:[{pool:foreignPool.id,lead:orphan.id},{pool:localPool.id,lead:orphan.id}]});
 assert.equal(await knownContact(actor,orphan.id),null);assert.equal(await knownAccount(actor,orphan.id),null);
 const race=await Promise.allSettled([changeLeadStage(actor,orphan.id,'Closed'),changeLeadStage(actor,orphan.id,'Closed')]);
 assert.ok(race.some(x=>x.status==='fulfilled'));
 const closed=await db.crm_Leads.findUnique({where:{id:orphan.id}});assert.equal(closed.pipeline_stage,'Closed');assert.ok(closed.accountsIDs);
 const ac=await db.crm_Accounts.findUnique({where:{id:closed.accountsIDs}});assert.equal(ac.team_id,a.id);assert.equal(ac.createdBy,owner.user.id);
 const contacts=await db.crm_Contacts.findMany({where:{team_id:a.id,tags:{has:'leadId:'+orphan.id}}});assert.equal(contacts.length,1);assert.equal(contacts[0].accountsIDs,ac.id);assert.equal(contacts[0].opt_out,true);
 assert.ok(contacts[0].tags.includes('lead_pool:Local label'));assert.ok(!contacts[0].tags.includes('lead_pool:Foreign label'));
 assert.equal(await knownAccount(actor,orphan.id),ac.id);
 const corrupt=await person(owner.user.id,a.id,{accountsIDs:foreignAccount.id,pipeline_stage:'Identify'});
 await assert.rejects(()=>changeLeadStage(actor,corrupt.id,'Closed'),/Account unavailable/);
 assert.equal((await db.crm_Leads.findUnique({where:{id:corrupt.id}})).pipeline_stage,'Identify');
 const ambiguous=await person(owner.user.id,a.id,{pipeline_stage:'Identify'});
 await db.crm_Contacts.create({data:{last_name:'Peer tag',team_id:a.id,assigned_to:peer.user.id,tags:['leadId:'+ambiguous.id]}});
 await assert.rejects(()=>changeLeadStage(actor,ambiguous.id,'Closed'),/Existing contact requires authorized review/);
 assert.equal((await db.crm_Leads.findUnique({where:{id:ambiguous.id}})).accountsIDs,null);
 const fakeEmail=email();assert.equal(await ensureLeadAndAccountForCandidate({email:fakeEmail},owner.user.id,a.id),null);
 assert.equal(await db.crm_Leads.count({where:{email:fakeEmail}}),0);
 const stored=await db.crm_Leads.findUnique({where:{id}});assert.equal(stored.assigned_to,owner.user.id);
 await db.users.update({where:{id:owner.user.id},data:{session_version:{increment:1}}});
 await assert.rejects(()=>knownContact(actor,id),/authorization changed/);
 await expect(owner.req,root,'PUT',{id,firstName:'Stale'},401);
 console.log('Lead conversion: real HTTP isolation, scoped assignee/account/project, duplicate privacy, contact consent preservation, atomic stage+account, concurrency, foreign pool/tag and corrupt relation rejection, legacy raw candidate deny and revoked actor passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
