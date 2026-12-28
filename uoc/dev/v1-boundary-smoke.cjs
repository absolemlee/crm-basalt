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
 const a=await db.team.create({data:{name:"API family A",slug:"api-family-a-"+suffix(),subscription_plan:"STARTER"}}),b=await db.team.create({data:{name:"API family B",slug:"api-family-b-"+suffix(),subscription_plan:"STARTER"}});
 const [admin,member,peer,foreign]=await Promise.all([fixture(a.id,"ADMIN"),fixture(a.id),fixture(a.id),fixture(b.id,"ADMIN")]);
 const raw="sk_live_"+randomBytes(16).toString("hex"),key=await db.crm_ApiKeys.create({data:{tenant_id:a.id,created_by:admin.user.id,name:"Synthetic key",key_prefix:raw.slice(0,12),key_hash:await bcrypt.hash(raw,10)}});
 const auth={authorization:"Bearer "+raw};
 const request=client();const req=(path,opts={})=>request(path,{...opts,headers:{...Object.fromEntries(new Headers(opts.headers||{})),...auth}});
 const lead=(u,name)=>db.crm_Leads.create({data:{team_id:u.user.team_id,assigned_to:u.user.id,lastName:name,email:email()}});
 const [local,other,remote]=await Promise.all([lead(member,"Local"),lead(peer,"Other local"),lead(foreign,"Foreign")]);
 const contact=await db.crm_Contacts.create({data:{v:1,team_id:a.id,last_name:"Local contact",email:email()}});
 const remoteContact=await db.crm_Contacts.create({data:{v:1,team_id:b.id,last_name:"Foreign contact",email:email()}});
 const messages="/api/v1/messages",conv="shared-"+suffix();
 const mk=(extra)=>db.crm_Lead_Activities.create({data:{type:"API_MESSAGE",channel:"API",direction:"INBOUND",conversation_id:conv,...extra}});
 const valid=await mk({lead:local.id,user:member.user.id,body:"Local message"});
 const foreignActivity=await mk({lead:remote.id,user:foreign.user.id,body:"Foreign secret"});
 const orphan=await mk({body:"Orphan secret"});
 const mixed=await mk({lead:local.id,contact:remoteContact.id,body:"Mixed secret"});
 const wrongUser=await mk({lead:local.id,user:foreign.user.id,body:"Foreign actor secret"});
 await expect(client(),messages,"GET",null,401);
 await expect(member.req,messages,"GET",null,401,auth);
 await expect(foreign.req,messages,"GET",null,401,auth);
 await expect(req,messages+"?leadId="+remote.id,"GET",null,404);
 await expect(req,messages+"?contactId="+remoteContact.id,"GET",null,404);
 await expect(req,messages+"?page=NaN","GET",null,400);
 const rows=(await(await expect(req,messages+"?conversation_id="+conv,"GET",null,200)).json()).data;
 assert.deepEqual(rows.map(x=>x.id),[valid.id]);
 const thread=(await(await expect(req,messages+"/threads/"+conv,"GET",null,200)).json()).data;
 assert.deepEqual(thread.messages.map(x=>x.id),[valid.id]);assert.ok(!JSON.stringify(thread).includes("secret"));
 for(const m of [foreignActivity,orphan,mixed,wrongUser])await expect(req,messages+"/"+m.id,"GET",null,404);
 const one=(await(await expect(req,messages+"/"+valid.id,"GET",null,200)).json()).data;assert.deepEqual(one.thread.map(x=>x.id),[valid.id]);
 await expect(req,messages,"POST",{to:{leadId:remote.id},body:"No"},404);
 await expect(req,messages,"POST",{to:{leadId:local.id,contactId:contact.id},body:"No"},400);
 await expect(req,messages,"POST",{to:{leadId:local.id},body:"No",channel:"email"},409);
 await expect(req,messages,"POST",{to:{leadId:other.id},body:"No",conversation_id:conv},404);
 const note=(await(await expect(req,messages,"POST",{to:{leadId:local.id},body:"Note",conversation_id:conv,metadata:{secret:"forged"},channel:"note"},201)).json()).data;
 assert.equal(note.delivery,"recorded-only");assert.equal((await db.crm_Lead_Activities.findUnique({where:{id:note.id}})).user,admin.user.id);
 const inbound=(await(await expect(req,messages+"/inbound","POST",{contactId:contact.id,body:"Manual inbound"},201)).json()).data;assert.equal(inbound.delivery,"recorded-only");
 const unknown=email();await expect(req,messages+"/inbound","POST",{email:unknown,body:"No auto-created contact"},404);assert.equal(await db.crm_Contacts.count({where:{email:unknown}}),0);
 const account=await db.crm_Accounts.create({data:{v:1,name:"Local account",team_id:a.id,assigned_to:admin.user.id}}),foreignAccount=await db.crm_Accounts.create({data:{v:1,name:"Foreign account",team_id:b.id,assigned_to:foreign.user.id}});
 const initial=await db.crm_Opportunities_Sales_Stages.create({data:{v:1,name:"Initial "+suffix(),probability:10}}),won=await db.crm_Opportunities_Sales_Stages.create({data:{v:1,name:"Won "+suffix(),probability:100}});
 const opp="/api/v1/opportunities";
 await expect(req,opp,"POST",{name:"Invalid account",accountId:foreignAccount.id},404);
 await expect(req,opp,"POST",{name:"Invalid assignee",assigned_to:foreign.user.id},404);
 await expect(req,opp,"POST",{name:"Bad stage",sales_stage:suffix()},400);
 const good=(await(await expect(req,opp,"POST",{name:"Local opportunity",accountId:account.id,budget:100,sales_stage:initial.id},201)).json()).data;assert.equal(good.account,account.id);assert.equal(good.sales_stage,initial.id);
 const foreignOpp=await db.crm_Opportunities.create({data:{name:"Foreign opportunity",team_id:b.id,assigned_to:foreign.user.id}});
 const corrupt=await db.crm_Opportunities.create({data:{name:"Corrupt relation",team_id:a.id,account:foreignAccount.id}});
 await expect(req,opp+"/"+foreignOpp.id,"GET",null,404);await expect(req,opp+"/"+corrupt.id,"GET",null,404);
 await expect(req,opp+"/"+good.id,"PUT",{account:foreignAccount.id},409);
 await expect(req,opp+"/"+good.id,"PUT",{budget:-1},400);
 await expect(req,opp+"/"+good.id,"PUT",{budget:120,sales_stage:won.id},200);
 assert.equal((await db.crm_Opportunities.findUnique({where:{id:good.id}})).budget,120);
 const owned=await db.crm_Opportunities.create({data:{name:"Member opportunity",team_id:a.id,assigned_to:member.user.id,sales_stage:initial.id,expected_revenue:123}});
 const browser="/api/crm/opportunity/"+owned.id;
 await expect(peer.req,browser,"PUT",{destination:won.id},404);await expect(member.req,browser,"PUT",{destination:won.id},403,{"sec-fetch-site":"cross-site"});
 await expect(member.req,browser,"PUT",{source:initial.id,destination:won.id},200);
 const updated=await db.crm_Opportunities.findUnique({where:{id:owned.id}});assert.equal(updated.sales_stage,won.id);assert.ok(updated.account);
 assert.equal((await db.crm_Accounts.findUnique({where:{id:updated.account}})).team_id,a.id);
 await expect(member.req,browser,"PUT",{source:won.id,destination:won.id},200);assert.equal((await db.crm_Opportunities.findUnique({where:{id:owned.id}})).account,updated.account);
 await expect(member.req,browser,"DELETE",null,409);
 const tasks="/api/v1/tasks",task=(await(await expect(req,tasks,"POST",{title:"A task",description:"Content",status:"TODO",priority:"HIGH"},201)).json()).data;
 assert.equal(task.status,"ACTIVE");assert.equal(task.description,"Content");
 const tdb=await db.tasks.findUnique({where:{id:task.id}});assert.equal(tdb.team_id,a.id);assert.equal(tdb.user,admin.user.id);
 await expect(req,tasks+"/"+task.id,"PUT",{status:"COMPLETE",description:"Done"},200);
 assert.equal((await db.tasks.findUnique({where:{id:task.id}})).taskStatus,"COMPLETE");
 await expect(req,tasks,"POST",{title:"No",team_id:b.id},409);
 const ft=await db.tasks.create({data:{v:1,title:"Foreign task",team_id:b.id,position:0,priority:"LOW",user:foreign.user.id}});
 await expect(req,tasks+"/"+ft.id,"GET",null,404);await expect(req,tasks+"/"+ft.id,"PUT",{title:"No"},404);
 const ct=await db.tasks.create({data:{v:1,title:"Corrupt task",team_id:a.id,position:0,priority:"LOW",accountId:foreignAccount.id}});
 await expect(req,tasks+"/"+ct.id,"GET",null,404);
 const ctx={key:{tenantId:a.id,apiKeyId:key.id,issuerId:admin.user.id,issuerVersion:admin.user.session_version},teamId:a.id,userId:admin.user.id,version:admin.user.session_version,isAdmin:true};
 await confirmKey(prismadb,ctx);await db.crm_ApiKeys.update({where:{id:key.id},data:{status:"REVOKED"}});await assert.rejects(()=>confirmKey(prismadb,ctx),e=>e.status===401);await expect(req,messages,"GET",null,401);
 console.log("V1 messages every row scope, orphan/mixed/thread denial, notes/inbound review, opportunity and task local relations, mixed credentials and key revocation passed.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
