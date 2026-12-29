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
 const accountPath="/api/v1/accounts",contacts="/api/v1/contacts",leads="/api/v1/leads";
 const foreignAccount=await db.crm_Accounts.create({data:{v:0,name:"Foreign",team_id:b.id,assigned_to:foreign.user.id}});
 const corrupt=await db.crm_Leads.create({data:{lastName:"Corrupt",team_id:a.id,accountsIDs:foreignAccount.id}});
 const remote=await db.crm_Leads.create({data:{lastName:"Foreign",team_id:b.id}});
 await expect(req,leads+"/"+remote.id,"GET",null,404);await expect(req,leads+"/"+corrupt.id,"GET",null,404);
 await expect(req,leads+"?pageSize=101","GET",null,400);
 await expect(req,leads,"POST",{lastName:"Denied",team_id:b.id},400);
 const account=(await(await expect(req,accountPath,"POST",{name:"API account",email:email()},201)).json()).data;
 const remoteChild=await db.crm_Contacts.create({data:{last_name:"Remote child",team_id:b.id,accountsIDs:account.id}});
 const accountRead=(await(await expect(req,accountPath+"/"+account.id,"GET",null,200)).json()).data;
 assert.ok(!JSON.stringify(accountRead).includes(remoteChild.id));
 await expect(req,accountPath+"/"+foreignAccount.id,"PUT",{name:"No"},404);
 const em=email(),created=(await(await expect(req,leads,"POST",{lastName:"API lead",email:em},201)).json()).data;
 const row=await db.crm_Leads.findUnique({where:{id:created.id}});
 assert.equal(row.assigned_to,admin.user.id);assert.equal(row.opt_out,true);
 await expect(req,leads,"POST",{lastName:"API lead",email:em.toUpperCase()},200);
 await expect(req,leads,"POST",{lastName:"Implied overwrite",email:em},409);
 await db.crm_Leads.update({where:{id:created.id},data:{opt_in_verification_token:"sentinel-secret",outreach_open_token:"pixel-secret",call_recording_url:"recording-secret",opt_in_boolean:true,opt_out:false}});
 const read=(await(await expect(req,leads+"/"+created.id,"GET",null,200)).json()).data;
 assert.ok(!JSON.stringify(read).includes("secret"));
 await expect(req,leads+"/"+created.id,"PUT",{opt_out:false},400);
 await expect(req,leads+"/"+created.id,"PUT",{email:email()},200);
 const changed=await db.crm_Leads.findUnique({where:{id:created.id}});assert.equal(changed.opt_in_boolean,false);assert.equal(changed.opt_out,true);assert.equal(changed.opt_in_verification_token,null);
 const c=(await(await expect(req,contacts,"POST",{last_name:"API contact",email:email(),tags:["known"]},201)).json()).data;
 await expect(req,contacts+"/"+c.id,"PUT",{tags:["leadId:"+created.id]},400);
 await db.crm_Contacts.update({where:{id:c.id},data:{portal_access_nonce:"private-nonce"}});
 const cr=(await(await expect(req,contacts+"/"+c.id,"GET",null,200)).json()).data;assert.ok(!JSON.stringify(cr).includes("private-nonce"));
 await expect(req,contacts+"/"+c.id,"DELETE",null,200);assert.equal((await db.crm_Contacts.findUnique({where:{id:c.id}})).status,false);
 await expect(req,leads+"/"+created.id,"DELETE",null,200);assert.equal((await db.crm_Leads.findUnique({where:{id:created.id}})).status,"ARCHIVED");
 await expect(req,accountPath+"/"+account.id,"DELETE",null,200);assert.equal((await db.crm_Accounts.findUnique({where:{id:account.id}})).status,"Inactive");
 await db.crm_ApiKeys.update({where:{id:key.id},data:{status:"REVOKED"}});await expect(req,leads,"GET",null,401);
 console.log("V1 CRM records: projection, tenant relations, explicit audited mutation, opt-out, duplicate and retention checks passed.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
