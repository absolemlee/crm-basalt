const {enrolled,mfaCode}=require('./privileged-fixture.cjs');
const {PrismaClient}=require('@prisma/client');
const bcrypt=require('bcryptjs');
const {randomBytes,createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const db=new PrismaClient(),base='http://127.0.0.1:3000';
const suffix=()=>randomBytes(8).toString('hex');
const json=(method,body)=>({method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
function client(){
 const cookies=new Map();
 return async function req(path,opts={}){
  const headers=new Headers(opts.headers);
  if(cookies.size)headers.set('cookie',[...cookies].map(([k,v])=>k+'='+v).join('; '));
  const r=await fetch(base+path,{...opts,headers,redirect:'manual',signal:AbortSignal.timeout(120000)});
  for(const c of r.headers.getSetCookie()){const pair=c.split(';')[0];const i=pair.indexOf('=');const key=pair.slice(0,i),value=pair.slice(i+1);if(value)cookies.set(key,value);else cookies.delete(key);}
  return r;
 };
}
async function fixture(team,role) {
 const password=suffix()+suffix();
 const user=await db.users.create({data:{email:'uoc-db-'+suffix()+'@example.invalid',name:'Synthetic '+role,password:await bcrypt.hash(createHash('sha256').update(password).digest('hex'),12),userStatus:'ACTIVE',team_id:team.id,team_role:role,termsAccepted:true,...enrolled(role)}});
 const req=client(),csrf=await(await req('/api/auth/csrf')).json();
 const login=await req('/api/auth/callback/credentials',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrfToken:csrf.csrfToken,email:user.email,password,mfaCode:await mfaCode(user),callbackUrl:base+'/sign-in',json:'true'})});
 assert.ok(login.status<400);
 assert.equal((await(await req('/api/auth/session')).json()).user?.id,user.id);
 return{user,req};
}
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:"Scope A",slug:"scope-a-"+suffix()}}), b=await db.team.create({data:{name:"Scope B",slug:"scope-b-"+suffix()}});
 const [admin,member,foreign,viewer]=await Promise.all([fixture(a,'ADMIN'),fixture(a,'MEMBER'),fixture(b,'ADMIN'),fixture(a,'VIEWER')]);
 const own=await db.crm_Leads.create({data:{lastName:"Owned lead",team_id:a.id,assigned_to:member.user.id}});
 const other=await db.crm_Leads.create({data:{lastName:"Foreign lead",team_id:b.id,assigned_to:foreign.user.id}});
 const account=await db.crm_Accounts.create({data:{name:"Own account",v:0,team_id:a.id,assigned_to:member.user.id,email:"synthetic-shared@example.invalid"}});
 const foreignAccount=await db.crm_Accounts.create({data:{name:"Foreign account",v:0,team_id:b.id,email:"synthetic-shared@example.invalid"}});
 const child=await db.crm_Accounts.create({data:{name:"Local assigned child",v:0,team_id:a.id,assigned_to:member.user.id,parent_account_id:account.id}});
 const otherChild=await db.crm_Accounts.create({data:{name:"Local other child",v:0,team_id:a.id,assigned_to:admin.user.id,parent_account_id:account.id}});
 const foreignChild=await db.crm_Accounts.create({data:{name:"Foreign linked child",v:0,team_id:b.id,assigned_to:foreign.user.id,parent_account_id:account.id}});
 const hierarchyPath=id=>'/api/crm/account/'+id+'/hierarchy';
 assert.equal((await client()(hierarchyPath(account.id))).status,401);
 assert.equal((await admin.req(hierarchyPath(foreignAccount.id))).status,404);
 assert.equal((await member.req(hierarchyPath(otherChild.id))).status,404);
 let hierarchy=await member.req(hierarchyPath(child.id));assert.equal(hierarchy.status,200);
 let tree=(await hierarchy.json()).root;assert.equal(tree.id,account.id);assert.deepEqual(tree.children.map(x=>x.id),[child.id]);
 hierarchy=await admin.req(hierarchyPath(account.id));assert.equal(hierarchy.status,200);
 tree=(await hierarchy.json()).root;assert.deepEqual(new Set(tree.children.map(x=>x.id)),new Set([child.id,otherChild.id]));
 assert.ok(!JSON.stringify(tree).includes(foreignChild.id));
 const campaignA=await db.crm_Outreach_Campaigns.create({data:{name:"Local campaign",team_id:a.id,user:admin.user.id}});
 const campaignB=await db.crm_Outreach_Campaigns.create({data:{name:"Foreign campaign",team_id:b.id,user:foreign.user.id}});
 const ownItem=await db.crm_Outreach_Items.create({data:{campaign:campaignA.id,channel:"EMAIL",account_id:account.id,candidate_email:"synthetic-shared@example.invalid",subject:"Local only"}});
 const otherItem=await db.crm_Outreach_Items.create({data:{campaign:campaignB.id,channel:"EMAIL",account_id:foreignAccount.id,candidate_email:"synthetic-shared@example.invalid",subject:"Foreign private"}});
 await db.crm_Lead_Activities.create({data:{lead:other.id,type:"note",metadata:{text:"Foreign note"}}});
 const ownInvoice=await db.invoices.create({data:{invoice_file_mimeType:"application/pdf",invoice_file_url:"",team_id:a.id}});
 const foreignInvoice=await db.invoices.create({data:{invoice_file_mimeType:"application/pdf",invoice_file_url:"",team_id:b.id}});

 // Existing invoice route uses a unique ID query without a tenant predicate;
 // this verifies that the actual shared session extension supplies the bound.
 assert.equal((await member.req('/api/invoice/refetch',{method:"POST"})).status,403);
 assert.equal((await admin.req('/api/invoice/'+ownInvoice.id)).status,200);
 assert.equal((await admin.req('/api/invoice/'+foreignInvoice.id)).status,404);
 assert.equal((await admin.req('/api/invoice/'+foreignInvoice.id,{method:"DELETE"})).status,404);
 assert.ok(await db.invoices.findUnique({where:{id:foreignInvoice.id}}));
 assert.equal((await admin.req('/api/crm/leads/'+other.id+'/notes')).status,404);
 assert.equal((await admin.req('/api/crm/leads/'+other.id+'/notes',json('POST',{text:"Denied"}))).status,404);
 assert.equal((await member.req('/api/crm/leads/'+own.id+'/notes')).status,200);
 assert.equal((await viewer.req('/api/crm/leads/'+own.id+'/notes',json('POST',{text:"Denied viewer"}))).status,403);
 assert.equal((await admin.req('/api/crm/leads/'+other.id+'/activities/transcript',json('POST',{text:"Denied"}))).status,404);
 assert.equal((await admin.req('/api/crm/leads/'+other.id+'/voice-prompt',json('POST',{prompt:"Denied"}))).status,404);
 assert.equal((await member.req('/api/crm/leads/'+own.id+'/voice-prompt',json('POST',{prompt:"Synthetic local"}))).status,200);
 assert.equal((await member.req('/api/outreach/reset/'+own.id,{method:"POST"})).status,200);
 assert.equal((await admin.req('/api/outreach/reset/'+other.id,{method:"POST"})).status,404);
 assert.equal((await admin.req('/api/crm/account/'+foreignAccount.id+'/outreach')).status,404);
 const response=await member.req('/api/crm/account/'+account.id+'/outreach');
 assert.equal(response.status,200);const ids=(await response.json()).items.map(x=>x.id);
 assert.ok(ids.includes(ownItem.id));assert.ok(!ids.includes(otherItem.id));
 assert.equal((await admin.req('/api/crm/account/'+foreignAccount.id+'/watch',{method:"POST"})).status,404);
 assert.equal((await member.req('/api/crm/account/'+account.id+'/watch',{method:"POST"})).status,200);
 assert.equal((await member.req('/api/crm/account/'+account.id+'/unwatch',{method:"POST"})).status,200);
 assert.equal((await db.crm_Leads.findUnique({where:{id:own.id}})).voice_prompt_override,"Synthetic local");
 assert.equal((await db.crm_Leads.findUnique({where:{id:other.id}})).lastName,"Foreign lead");
 assert.equal(await db.crm_Lead_Activities.count({where:{lead:other.id,type:"note"}}),1);
 console.log("Session-scoped invoice unique read/delete, linked lead/account authorization and positive operations passed.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
