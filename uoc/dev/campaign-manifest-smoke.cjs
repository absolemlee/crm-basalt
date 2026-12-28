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
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:'Campaign A',slug:'cam-a-'+suffix()}}),b=await db.team.create({data:{name:'Campaign B',slug:'cam-b-'+suffix()}});
 const [owner,peer,admin,foreign,viewer]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id,'ADMIN'),fixture(b.id),fixture(a.id,'VIEWER')]);
 const lead=(u,t,extra={})=>db.crm_Leads.create({data:{lastName:'Synthetic campaign lead',email:email(),team_id:t,assigned_to:u,...extra}});
 const [own,own2,peerLead,foreignLead]=await Promise.all([lead(owner.user.id,a.id),lead(owner.user.id,a.id),lead(peer.user.id,a.id),lead(foreign.user.id,b.id)]);
 const pool=await db.crm_Lead_Pools.create({data:{name:'Local pool',team_id:a.id,user:owner.user.id}});
 const otherPool=await db.crm_Lead_Pools.create({data:{name:'Foreign pool',team_id:b.id,user:foreign.user.id}});
 await db.crm_Lead_Pools_Leads.create({data:{pool:pool.id,lead:own.id}});
 const board=await db.boards.create({data:{v:1,title:'Approval required',description:'Synthetic',team_id:a.id,user:owner.user.id,require_approval:true}});
 const foreignBoard=await db.boards.create({data:{v:1,title:'Foreign secret',description:'Synthetic',team_id:b.id,user:foreign.user.id}});
 const foreignBrand=await db.teamBrandIdentity.create({data:{team_id:b.id,company_name:'Foreign brand'}});
 const root='/api/campaigns', body={name:'Validated recipient campaign',channels:['EMAIL'],leadIds:[own.id],status:'DRAFT',followupConfig:{enabled:false}};
 await expect(client(),root,'POST',body,401);
 await expect(viewer.req,root,'POST',body,401);
 await expect(owner.req,root,'POST',body,403,{'sec-fetch-site':'cross-site'});
 for(const ext of [{leadIds:[foreignLead.id]},{leadIds:[peerLead.id]},{leadIds:[suffix()]},{poolId:otherPool.id},{projectId:foreignBoard.id},{brandId:foreignBrand.id},{poolId:pool.id,leadIds:[own2.id]}]){
  await expect(owner.req,root,'POST',{...body,...ext},403);
 }
 await expect(owner.req,root,'POST',{...body,status:'ACTIVE',projectId:board.id},409);
 await expect(owner.req,root,'POST',{...body,status:'ACTIVE',channels:['SMS']},409);
 let r=await expect(owner.req,root,'POST',{...body,leadIds:[own.id,own.id],poolId:pool.id},200);
 const id=(await r.json()).id,path=root+'/'+id;
 let c=await db.crm_Outreach_Campaigns.findUnique({where:{id}});assert.equal(c.manifest_locked,true);assert.deepEqual(c.manifest_lead_ids,[own.id]);assert.equal(c.total_leads,1);
 assert.equal(await db.crm_Outreach_Items.count({where:{campaign:id}}),1);
 await expect(peer.req,path,'GET',null,404);await expect(foreign.req,path,'GET',null,404);
 await expect(peer.req,path,'PATCH',{status:'ACTIVE'},404);
 await expect(peer.req,root,'PUT',{id,leadIds:[peerLead.id]},404);
 await expect(owner.req,root,'PUT',{id,leadIds:[foreignLead.id]},403);
 assert.equal(await db.crm_Outreach_Items.count({where:{campaign:id}}),1);
 await expect(owner.req,root,'PUT',{id,poolId:null,leadIds:[own2.id]},200);
 c=await db.crm_Outreach_Campaigns.findUnique({where:{id}});assert.deepEqual(c.manifest_lead_ids,[own2.id]);
 assert.equal(await db.crm_Outreach_Items.count({where:{campaign:id,lead:own2.id}}),1);
 await expect(owner.req,path,'PATCH',{status:'ACTIVE'},200);
 await expect(owner.req,root,'PUT',{id,leadIds:[own.id]},409);
 await expect(owner.req,'/api/outreach/send','POST',{campaignId:id,leadIds:[own.id]},403); // no external provider/AI
 await expect(owner.req,path,'PATCH',{status:'DRAFT'},409);
 await expect(owner.req,path+'/auto-reply','POST',{enabled:false},403);
 await expect(admin.req,path+'/auto-reply','POST',{enabled:true},409);
 await expect(admin.req,path+'/auto-reply','POST',{enabled:false},200);
 await expect(peer.req,path+'/repair','POST',{},404);
 // Corrupt legacy relation must be hidden; GET never changes status or counters.
 const corrupt=await db.crm_Outreach_Items.create({data:{campaign:id,lead:foreignLead.id,channel:'EMAIL',status:'SENT',message_id:'synthetic'}});
 const before=await db.crm_Outreach_Campaigns.findUnique({where:{id}});
 r=await expect(owner.req,path,'GET',null,200);const detail=await r.json();assert.ok(!detail.outreach_items.some(i=>i.id===corrupt.id));assert.equal(detail.emails_sent,before.emails_sent);
 assert.equal((await db.crm_Outreach_Campaigns.findUnique({where:{id}})).emails_sent,before.emails_sent);
 const listing=await(await expect(peer.req,root,'GET',null,200)).json();assert.ok(!listing.campaigns.some(c=>c.id===id));
 r=await expect(owner.req,root,'POST',{...body,projectId:board.id,status:'PENDING_APPROVAL'},200);
 const pending=(await r.json()).id,pendingPath=root+'/'+pending;
 await expect(owner.req,pendingPath,'PATCH',{status:'ACTIVE'},409);
 await expect(owner.req,pendingPath+'/approve','POST',{},403);
 await expect(foreign.req,pendingPath+'/approve','POST',{},403); // foreign member cannot approve
 await expect(admin.req,pendingPath+'/approve','POST',{},200);
 await expect(admin.req,pendingPath+'/approve','POST',{},409);
 const foreignPending=(await (await expect(foreign.req,root,'POST',{...body,leadIds:[foreignLead.id],status:'PENDING_APPROVAL'},200)).json()).id;
 await expect(admin.req,root+'/'+foreignPending+'/approve','POST',{},404);
 // Archive retains history/lead status; scoped job cancel; foreign corrupted job stays untouched.
 await db.crm_Leads.update({where:{id:own2.id},data:{outreach_status:'SENT',opt_out:true}});
 const localJob=await db.crm_Cron_Jobs.create({data:{team_id:a.id,user_id:owner.user.id,campaign_id:id,job_type:'AUTO_FOLLOWUP'}});
 const foreignJob=await db.crm_Cron_Jobs.create({data:{team_id:b.id,user_id:foreign.user.id,campaign_id:id,job_type:'AUTO_FOLLOWUP'}});
 await expect(peer.req,path,'DELETE',null,404);
 await expect(admin.req,path,'DELETE',null,200);
 assert.equal((await db.crm_Outreach_Campaigns.findUnique({where:{id}})).status,'ARCHIVED');
 assert.equal(await db.crm_Outreach_Items.count({where:{campaign:id}}),2);
 assert.equal((await db.crm_Leads.findUnique({where:{id:own2.id}})).opt_out,true);
 assert.equal((await db.crm_Leads.findUnique({where:{id:own2.id}})).outreach_status,'SENT');
 assert.equal((await db.crm_Cron_Jobs.findUnique({where:{id:localJob.id}})).status,'COMPLETED');
 assert.equal((await db.crm_Cron_Jobs.findUnique({where:{id:foreignJob.id}})).status,'ACTIVE');
 assert.ok(await db.systemActivity.count({where:{team_id:a.id,resource:id,action:'CAMPAIGN_ARCHIVED'}}));
 console.log('Campaign manifest: actual HTTP role/tenant/relations, draft lock, unlisted recipient denial, read-only sanitized detail, manager approval/replay, archival history and scoped cron jobs passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
