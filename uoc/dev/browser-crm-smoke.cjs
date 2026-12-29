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
 const a=await db.team.create({data:{name:"CRM core A",slug:"core-a-"+suffix(),subscription_plan:"STARTER"}}),b=await db.team.create({data:{name:"CRM core B",slug:"core-b-"+suffix(),subscription_plan:"STARTER"}});
 const [owner,peer,admin,foreign]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id,"ADMIN"),fixture(b.id,"ADMIN")]);
 const root="/api/crm/account",oppRoot="/api/crm/opportunity",origin={origin:base},defs=root+"/custom-fields";
 const fields=[{key:"segment",label:"Segment",tab:"Profile",type:"select",options:[{label:"Local",value:"local"}]}];
 await expect(client(),root,"GET",null,401);
 await expect(owner.req,defs,"PUT",{definitions:fields},403,origin);
 await expect(admin.req,defs,"PUT",{definitions:[{key:"__proto__",label:"Bad",tab:"Bad",type:"text"}]},400,origin);
 await expect(admin.req,defs,"PUT",{definitions:fields},200,origin);
 assert.equal((await(await expect(owner.req,defs,"GET",null,200)).json()).definitions[0].key,"segment");
 const body={name:"Local "+suffix(),email:email(),assigned_to:owner.user.id,status:"",description:"Local",custom_fields:{segment:"local"}};
 await expect(owner.req,root,"POST",{...body,assigned_to:foreign.user.id},403,origin);
 await expect(owner.req,root,"POST",{...body,custom_fields:{segment:"unknown"}},400,origin);
 await expect(owner.req,root,"POST",body,403,{origin:"https://evil.invalid"});
 const account=(await(await expect(owner.req,root,"POST",body,200,origin)).json()).newAccount;
 assert.equal(account.assigned_to,owner.user.id);assert.equal(account.custom_fields.segment,"local");
 const again=(await(await expect(owner.req,root,"POST",body,200,origin)).json()).newAccount;
 assert.equal(again.id,account.id);
 await expect(peer.req,root,"POST",{...body,assigned_to:peer.user.id},409,origin);
 const peerAccount=await db.crm_Accounts.create({data:{v:0,name:"Peer secret",team_id:a.id,assigned_to:peer.user.id,opt_in_verification_token:"SECRET-PEER"}});
 const remote=await db.crm_Accounts.create({data:{v:0,name:"Foreign secret",team_id:b.id,assigned_to:owner.user.id}});
 await expect(owner.req,root+"/"+peerAccount.id,"GET",null,404);
 await expect(owner.req,root+"/"+remote.id,"GET",null,404);
 await expect(peer.req,root,"PUT",{id:account.id,name:"Peer overwrite"},404,origin);
 await expect(owner.req,root,"PUT",{id:account.id,assigned_to:peer.user.id},403,origin);
 await db.crm_Accounts.update({where:{id:account.id},data:{opt_in_boolean:true,double_opt_in_boolean:true,opt_in_verification_token:"SECRET-ACCOUNT"}});
 await expect(owner.req,root,"PUT",{id:account.id,email:email()},200,origin);
 assert.equal((await db.crm_Accounts.findUnique({where:{id:account.id}})).opt_in_verification_token,null);
 const contact=await db.crm_Contacts.create({data:{v:0,last_name:"Local contact",team_id:a.id,assigned_to:owner.user.id,accountsIDs:account.id,portal_access_nonce:"SECRET-PORTAL"}});
 const foreignContact=await db.crm_Contacts.create({data:{v:0,last_name:"Foreign contact",team_id:b.id,assigned_to:foreign.user.id,accountsIDs:account.id}});
 const peerContact=await db.crm_Contacts.create({data:{v:0,last_name:"Peer contact",team_id:a.id,assigned_to:peer.user.id,accountsIDs:account.id}});
 const lead=await db.crm_Leads.create({data:{lastName:"Local lead",team_id:a.id,assigned_to:owner.user.id,accountsIDs:account.id,opt_in_verification_token:"SECRET-LEAD",call_recording_url:"https://legacy.invalid/private"}});
 await db.documents.create({data:{document_name:"Foreign document",team_id:b.id,created_by_user:foreign.user.id,document_file_mimeType:"text/plain",document_file_url:"https://legacy.invalid/foreign",accountsIDs:[account.id],status:"ACTIVE"}});
 const detail=(await(await expect(owner.req,root+"/"+account.id,"GET",null,200)).json()).account;
 assert.deepEqual(detail.contacts.map(x=>x.id),[contact.id]);assert.equal(detail.contacts[0].portal_access_nonce,null);assert.ok(!JSON.stringify(detail).includes("SECRET-"));
 const selectors=await(await expect(owner.req,oppRoot,"GET",null,200)).json();
 assert.ok(selectors.users.every(x=>x.id===owner.user.id&&x.password===undefined&&x.mfaSecret===undefined));assert.ok(!selectors.accounts.some(x=>x.id===peerAccount.id||x.id===remote.id));assert.ok(!selectors.contacts.some(x=>x.id===foreignContact.id||x.id===peerContact.id));assert.ok(!JSON.stringify(selectors).includes("SECRET-"));
 const leadDetail=(await(await expect(owner.req,"/api/crm/records/leads/"+lead.id,"GET",null,200)).json()).record;assert.equal(leadDetail.call_recording_url,null);assert.equal(leadDetail.opt_in_verification_token,undefined);
 const stage=await db.crm_Opportunities_Sales_Stages.create({data:{v:0,name:"Local scope "+suffix(),probability:10}});
 const o={name:"Local opportunity",account:account.id,assigned_to:owner.user.id,budget:"250",expected_revenue:"200",currency:"USD",sales_stage:stage.id,contact:contact.id};
 await expect(owner.req,oppRoot,"POST",{...o,account:remote.id},404,origin);
 await expect(owner.req,oppRoot,"POST",{...o,contact:foreignContact.id},404,origin);
 await expect(owner.req,oppRoot,"POST",{...o,expected_revenue:"-1"},400,origin);
 const opportunity=(await(await expect(owner.req,oppRoot,"POST",o,200,origin)).json()).newOpportunity;
 await expect(peer.req,oppRoot,"PUT",{id:opportunity.id,name:"Unauthorized"},404,origin);
 await expect(owner.req,oppRoot,"PUT",{id:opportunity.id,account:peerAccount.id},404,origin);
 const changed=(await(await expect(owner.req,oppRoot,"PUT",{id:opportunity.id,name:"Updated local",expected_revenue:225},200,origin)).json()).updatedOpportunity;assert.equal(changed.expected_revenue,225);
 await expect(owner.req,"/api/crm/records/opportunities/"+opportunity.id,"GET",null,200);
 await expect(owner.req,root+"/"+account.id,"DELETE",null,200,origin);
 assert.equal((await db.crm_Accounts.findUnique({where:{id:account.id}})).status,"Inactive");assert.ok(await db.crm_Contacts.findUnique({where:{id:contact.id}}));assert.ok(await db.crm_Opportunities.findUnique({where:{id:opportunity.id}}));
 await db.crm_Accounts.update({where:{id:account.id},data:{assigned_to:peer.user.id,createdBy:peer.user.id}});
 await expect(owner.req,root+"/"+account.id,"GET",null,404);
 await expect(owner.req,"/api/crm/records/leads/"+lead.id,"GET",null,404);
 console.log("Browser CRM: scoped projections and selector credentials redacted, definitions allowlist, duplicate privacy, account consent reset and retention, opportunity exact relation mutation and revocation passed.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
