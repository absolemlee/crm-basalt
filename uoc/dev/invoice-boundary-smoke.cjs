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


const {invoiceAmount,invoiceFromOpp}=require('../../lib/invoice-boundary.ts');
const {resolveMailboxActor}=require('../../lib/mailbox-sync.ts');
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:"Invoice A",slug:"invoice-a-"+suffix(),subscription_plan:"STARTER"}}),b=await db.team.create({data:{name:"Invoice B",slug:"invoice-b-"+suffix(),subscription_plan:"STARTER"}});
 const [owner,peer,admin,foreign]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id,"ADMIN"),fixture(b.id,"ADMIN")]);
 const root="/api/invoice",origin={origin:base};
 const account=await db.crm_Accounts.create({data:{v:0,name:"Local invoice account",team_id:a.id,assigned_to:owner.user.id,email:"customer@example.invalid"}});
 const remote=await db.crm_Accounts.create({data:{v:0,name:"Foreign invoice account",team_id:b.id,assigned_to:foreign.user.id}});
 const opp=await db.crm_Opportunities.create({data:{name:"Invoice local feature",team_id:a.id,assigned_to:owner.user.id,account:account.id,expected_revenue:100,currency:"USD",status:"ACTIVE",invoiceIDs:[]}});
 const foreignOpp=await db.crm_Opportunities.create({data:{name:"Invoice foreign secret",team_id:b.id,assigned_to:foreign.user.id,account:remote.id,expected_revenue:100,currency:"USD",status:"ACTIVE"}});
 const corrupt=await db.crm_Opportunities.create({data:{name:"Invoice corrupt",team_id:a.id,assigned_to:owner.user.id,account:remote.id,expected_revenue:100,currency:"USD",status:"ACTIVE"}});
 await expect(client(),root,"GET",null,401);await expect(owner.req,root,"POST",{number:"TEST",amount:"10.00"},403,{origin:"https://evil.invalid"});
 for(const amount of ["-1","1e3","5.999","0","12x"])await expect(owner.req,root,"POST",{number:"BAD",amount},400,origin);
 await expect(owner.req,root,"POST",{number:"FOREIGN",amount:"12",opportunityId:foreignOpp.id},404,origin);
 await expect(owner.req,root,"POST",{number:"CORRUPT",amount:"12",opportunityId:corrupt.id},404,origin);
 const body={number:"inv-test",amount:"10.25",description:"Synthetic invoice"};
 const id=(await(await expect(owner.req,root,"POST",body,201,origin)).json()).invoiceId;
 assert.equal((await(await expect(owner.req,root,"POST",body,201,origin)).json()).invoiceId,id);
 await expect(owner.req,root,"POST",{...body,amount:"10.26"},409,origin);
 const row=await db.invoices.findUnique({where:{id}});assert.equal(row.invoice_amount,"10.25");assert.equal(row.team_id,a.id);assert.equal(row.assigned_user_id,owner.user.id);
 await expect(peer.req,root+"/"+id,"GET",null,404);await expect(foreign.req,root+"/"+id,"GET",null,404);
 await expect(admin.req,root+"/"+id,"GET",null,200);
 await expect(owner.req,root+"/"+id,"PATCH",{amount:"11.00",payment_status:"PAID"},409,origin);
 await expect(owner.req,root+"/"+id,"PATCH",{amount:"11.00",payment_status:"UNPAID",partner:"Local"},200,origin);
 await expect(owner.req,root+"/"+id+"/link-opportunity","POST",{opportunityId:foreignOpp.id,type:"crm_opportunity"},404,origin);
 await expect(owner.req,root+"/"+id+"/link-opportunity","POST",{opportunityId:opp.id,type:"crm_opportunity"},200,origin);
 await expect(owner.req,root+"/"+id+"/link-opportunity","POST",{opportunityId:opp.id,type:"crm_opportunity"},200,origin);
 assert.deepEqual((await db.crm_Opportunities.findUnique({where:{id:opp.id}})).invoiceIDs,[id]);assert.equal((await db.crm_Opportunities.findUnique({where:{id:opp.id}})).expected_revenue,100);
 assert.deepEqual((await db.invoices.findUnique({where:{id}})).opportunityIDs,[opp.id]);
 await expect(owner.req,root+"/"+id,"PATCH",{amount:"12.00"},409,origin);
 const actor=await resolveMailboxActor(owner.user.id),derived=await invoiceFromOpp(actor,opp.id);assert.equal((await invoiceFromOpp(actor,opp.id)).invoiceId,derived.invoiceId);
 const search=(await(await expect(owner.req,root+"/opportunities?q=Invoice","GET",null,200)).json()).opportunities;assert.ok(search.some(x=>x.id===opp.id));assert.ok(!search.some(x=>x.id===foreignOpp.id||x.id===corrupt.id));
 const board=(await(await expect(owner.req,"/api/projects","POST",{title:"Invoice project",description:"Private",status:"ACTIVE"},200,origin)).json()).newBoard;
 const proj=(await(await expect(owner.req,"/api/projects/"+board.id+"/opportunities","POST",{title:"Invoice work",category:"COMMISSIONED_WORK",valueEstimate:20},200,origin)).json()).opportunity;
 const second=(await(await expect(owner.req,root,"POST",{number:"INV-PROJECT",amount:"20.00"},201,origin)).json()).invoiceId;
 await expect(owner.req,root+"/"+second+"/link-opportunity","POST",{opportunityId:proj.id,type:"project_opportunity"},200,origin);
 assert.deepEqual((await db.project_Opportunities.findUnique({where:{id:proj.id}})).invoiceIDs,[second]);
 await db.invoices.update({where:{id:second},data:{invoice_file_url:"https://legacy.invalid/private",partner_IBAN:"SECRET-BANK",rossum_annotation_url:"https://legacy.invalid/secret",partner:"Local"}});
 const safe=(await(await expect(owner.req,root+"/"+second,"GET",null,200)).json()).invoice;
 assert.equal(safe.invoice_file_url,"");assert.equal(safe.partner_IBAN,null);assert.equal(safe.rossum_annotation_url,null);
 await expect(owner.req,root+"/money-s3-xml/"+id,"GET",null,409);await expect(owner.req,root+"/send-by-email/"+id,"GET",null,409);
 await expect(owner.req,root+"/rossum/get-rossum-embedded-url","POST",{rossum_annotation_url:"https://evil.invalid"},409,origin);
 await expect(owner.req,root+"/rossum/get-rossum-token","GET",null,409);
 await expect(owner.req,root+"/refetch","POST",{},403,origin);await expect(admin.req,root+"/refetch","POST",{},409,origin);
 await expect(owner.req,root+"/get-invoice-from-email","GET",null,401);await expect(owner.req,root+"/get-invoice-from-email","GET",null,409,{authorization:"Bearer "+process.env.CRON_SECRET});
 await expect(owner.req,"/api/my-account","POST",{company_name:"Synthetic",VAT_number:"TEST"},403,origin);
 await expect(admin.req,"/api/my-account","POST",{company_name:"Synthetic",VAT_number:"TEST"},200,origin);
 await expect(admin.req,"/api/my-account","POST",{company_name:"Duplicate",VAT_number:"TEST"},409,origin);
 await expect(admin.req,"/api/my-account","PUT",{company_name:"Updated"},200,origin);assert.equal((await db.myAccount.findFirst({where:{team_id:a.id}})).company_name,"Updated");
 await expect(owner.req,root+"/"+id,"DELETE",null,200,origin);assert.equal((await db.invoices.findUnique({where:{id}})).status,"Archived");assert.ok((await db.crm_Opportunities.findUnique({where:{id:opp.id}})).invoiceIDs.includes(id));
 await expect(owner.req,root+"/"+id,"PATCH",{amount:"10.25"},409,origin);
 const activity=(await(await expect(owner.req,root+"/"+id+"/activity","GET",null,200)).json()).activities;assert.ok(activity.some(x=>x.action==="INVOICE_ARCHIVED"));
 assert.ok(!(await(await expect(owner.req,root,"GET",null,200)).json()).invoices.some(x=>x.id===id));
 assert.equal(invoiceAmount("01.2"),"1.20");
 console.log("Invoices: exact actor/account/opportunity, bounded amounts, number retry, immutable settlement, receipt redaction, relation CAS/retention and no external actions passed.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
