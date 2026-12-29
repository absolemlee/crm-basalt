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
const {confirmKey}=require('../../lib/v1-boundary.ts');


async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:"Search scope A",slug:"search-a-"+suffix(),subscription_plan:"STARTER"}}),b=await db.team.create({data:{name:"Search scope B",slug:"search-b-"+suffix(),subscription_plan:"STARTER"}});
 const [owner,peer,admin,foreign]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id,"ADMIN"),fixture(b.id,"ADMIN")]);
 const q="needle"+suffix(),origin={origin:base},path="/api/fulltext-search",summary="/api/reports/summary",visual="/api/reports/visual-preview";
 const account=await db.crm_Accounts.create({data:{v:0,name:q+" local account",team_id:a.id,assigned_to:owner.user.id}});
 const peerAccount=await db.crm_Accounts.create({data:{v:0,name:q+" peer account",team_id:a.id,assigned_to:peer.user.id}});
 const foreignAccount=await db.crm_Accounts.create({data:{v:0,name:q+" foreign account",team_id:b.id,assigned_to:owner.user.id}});
 const lead=await db.crm_Leads.create({data:{lastName:q+" local lead",team_id:a.id,assigned_to:owner.user.id,accountsIDs:account.id,opt_in_verification_token:"SECRET-VERIFY"}});
 const badlead=await db.crm_Leads.create({data:{lastName:q+" corrupt lead",team_id:a.id,assigned_to:owner.user.id,accountsIDs:foreignAccount.id}});
 const contact=await db.crm_Contacts.create({data:{v:0,last_name:q+" local contact",team_id:a.id,assigned_to:owner.user.id,accountsIDs:account.id}});
 const opp=await db.crm_Opportunities.create({data:{name:q+" local deal",team_id:a.id,assigned_to:owner.user.id,account:account.id,currency:"USD",expected_revenue:100,status:"ACTIVE",invoiceIDs:[]}});
 const otherOpp=await db.crm_Opportunities.create({data:{name:q+" peer deal",team_id:a.id,assigned_to:peer.user.id,account:peerAccount.id,currency:"USD",expected_revenue:900,status:"ACTIVE"}});
 const board=(await(await expect(owner.req,"/api/projects","POST",{title:q+" project",description:"Local",status:"ACTIVE"},200,origin)).json()).newBoard;
 await db.boards.create({data:{v:0,title:q+" foreign board",description:"Foreign",team_id:b.id,user:foreign.user.id,sharedWith:[owner.user.id]}});
 const section=await db.sections.findFirst({where:{board:board.id}});
 const task=await(await expect(owner.req,"/api/projects/tasks/create-task/"+board.id,"POST",{title:q+" local task",section:section.id},200,origin)).json();
 await db.tasks.create({data:{v:0,title:q+" corrupt task",team_id:a.id,user:owner.user.id,section:section.id,position:0,priority:"normal",accountId:foreignAccount.id}});
 const invoice=(await(await expect(owner.req,"/api/invoice","POST",{number:"INV-"+suffix(),amount:"25.00",description:q+" local invoice",opportunityId:opp.id},201,origin)).json()).invoiceId;
 await db.invoices.create({data:{team_id:a.id,assigned_user_id:peer.user.id,assigned_account_id:peerAccount.id,invoice_amount:"200.00",invoice_currency:"USD",payment_status:"UNPAID",description:q+" peer invoice",invoice_file_url:"https://foreign.invalid",invoice_file_mimeType:"application/manual"}});
 await db.invoices.create({data:{team_id:a.id,assigned_user_id:owner.user.id,invoice_amount:"999.00",invoice_currency:"USD",payment_status:"UNPAID",status:"Archived",description:q+" archived invoice",invoice_file_url:"",invoice_file_mimeType:"application/manual"}});
 const doc=await db.documents.create({data:{document_name:q+" local document",team_id:a.id,created_by_user:owner.user.id,status:"ACTIVE",document_file_mimeType:"text/plain",document_file_url:"https://legacy.invalid/secret",key:"SECRET-KEY"}});
 await db.documents.create({data:{document_name:q+" peer document",team_id:a.id,created_by_user:peer.user.id,status:"ACTIVE",document_file_mimeType:"text/plain",document_file_url:"https://peer.invalid"}});
 await db.users.update({where:{id:owner.user.id},data:{name:q+" owner"}});
 await expect(client(),path,"POST",{data:q},401);await expect(owner.req,path,"POST",{data:""},400,origin);await expect(owner.req,path,"POST",{data:{password:{not:null}}},400,origin);
 const found=(await(await expect(owner.req,path,"POST",{data:q},200,origin)).json()).data;
 assert.deepEqual(found.accounts.map(x=>x.id),[account.id]);assert.deepEqual(found.leads.map(x=>x.id),[lead.id]);assert.deepEqual(found.contacts.map(x=>x.id),[contact.id]);assert.deepEqual(found.opportunities.map(x=>x.id),[opp.id]);assert.deepEqual(found.projects.map(x=>x.id),[board.id]);assert.deepEqual(found.tasks.map(x=>x.id),[task.id]);assert.deepEqual(found.invoices.map(x=>x.id),[invoice]);assert.deepEqual(found.documents.map(x=>x.id),[doc.id]);assert.deepEqual(found.users.map(x=>x.id),[owner.user.id]);
 const raw=JSON.stringify(found);for(const item of ["SECRET-VERIFY","SECRET-KEY","legacy.invalid","password","mfaSecret","foreign board","peer account","corrupt lead"])assert.ok(!raw.includes(item),item);
 const other=(await(await expect(foreign.req,path,"POST",{data:q},200,origin)).json()).data;assert.ok(!other.accounts.some(x=>x.id===account.id));
 const manager=(await(await expect(admin.req,path,"POST",{data:q},200,origin)).json()).data;assert.ok(manager.accounts.some(x=>x.id===peerAccount.id));assert.ok(!manager.accounts.some(x=>x.id===foreignAccount.id));assert.ok(!manager.leads.some(x=>x.id===badlead.id));
 const sums=(await(await expect(owner.req,summary,"GET",null,200)).json());assert.equal(sums.leads,1);assert.equal(sums.accounts,1);assert.equal(sums.invoices,1);assert.equal(sums.unrealizedRevenue,25);assert.equal(sums.forecastRevenue,75);assert.equal(sums.revenue,100);assert.equal(sums.actualRevenue,0);
 await expect(owner.req,visual,"POST",{objectType:"leads",fields:["opt_in_verification_token"],filters:[]},400,origin);
 await expect(owner.req,visual,"POST",{objectType:"accounts",fields:["name"],filters:[{field:"team_id",operator:"equals",value:b.id}]},400,origin);
 const report=(await(await expect(owner.req,visual,"POST",{objectType:"leads",fields:["lastName"],filters:[{field:"lastName",operator:"contains",value:q}]},200,origin)).json()).data;assert.deepEqual(report,[{id:lead.id,lastName:q+" local lead"}]);
 await db.crm_Accounts.update({where:{id:account.id},data:{assigned_to:peer.user.id}});
 const revoked=(await(await expect(owner.req,path,"POST",{data:q},200,origin)).json()).data;assert.equal(revoked.accounts.length,0);assert.equal(revoked.leads.length,0);assert.equal(revoked.invoices.length,0);
 console.log("Search and reports: exact tenant and record relationship, private projection, report field whitelist, recorded USD revenue and forecast deduplication, archive and revocation passed.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
