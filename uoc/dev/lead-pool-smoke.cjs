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


const crm=new PrismaClient({datasources:{db:{url:process.env.CRM_DATABASE_URL}}});
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 assert.match(process.env.CRM_DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_crm_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:"Pool scope A",slug:"pool-a-"+suffix(),subscription_plan:"STARTER"}}),b=await db.team.create({data:{name:"Pool scope B",slug:"pool-b-"+suffix(),subscription_plan:"STARTER"}});
 const [owner,member,peer,admin,foreign]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id),fixture(a.id,"ADMIN"),fixture(b.id,"ADMIN")]);
 const root="/api/crm/leads/pools",origin={origin:base};
 const p=await(await expect(owner.req,root,"POST",{name:"Local pool"},201,origin)).json();
 const cpool=await crm.crm_Lead_Pools.create({data:{name:"Separate CRM pool",user:owner.user.id,team_id:a.id,status:"ACTIVE",icpConfig:{secret:"SECRET-CONFIG"},assigned_members:[member.user.id,foreign.user.id]}});
 const foreignPool=await crm.crm_Lead_Pools.create({data:{name:"Legacy foreign",user:owner.user.id,team_id:b.id,status:"ACTIVE",icpConfig:{},assigned_members:[owner.user.id]}});
 const foreignPrimary=await db.crm_Lead_Pools.create({data:{name:"Foreign primary",user:foreign.user.id,team_id:b.id,status:"ACTIVE",assigned_members:[member.user.id]}});
 await expect(client(),root,"GET",null,401);await expect(owner.req,root+"/"+foreignPool.id,"GET",null,404);await expect(member.req,root+"/"+foreignPrimary.id,"GET",null,404);
 await expect(peer.req,root+"/"+p.id,"GET",null,404);await expect(member.req,root+"/"+p.id,"GET",null,404);
 const list=(await(await expect(owner.req,root,"GET",null,200)).json()).pools;
 assert.ok(list.some(x=>x.id===p.id));assert.ok(list.some(x=>x.id===cpool.id));assert.ok(!list.some(x=>x.id===foreignPool.id));assert.ok(!JSON.stringify(list).includes("SECRET-CONFIG"));
 const sep=(await(await expect(member.req,root+"/"+cpool.id,"GET",null,200)).json());assert.ok(!sep.assignedMembers.includes(foreign.user.id));
 const members=root+"/"+p.id+"/assign-member";
 await expect(owner.req,members,"POST",{userId:member.user.id},403,origin);
 await expect(admin.req,members,"POST",{userId:foreign.user.id},404,origin);
 await expect(admin.req,members,"POST",{userId:member.user.id},200,origin);
 await expect(admin.req,members,"POST",{userId:member.user.id},200,origin);
 assert.deepEqual((await db.crm_Lead_Pools.findUnique({where:{id:p.id}})).assigned_members,[member.user.id]);
 await expect(member.req,root+"/"+p.id,"GET",null,200);await expect(member.req,root+"/"+p.id,"PATCH",{name:"Bad"},404,origin);
 const leads=root+"/"+p.id+"/leads";
 await expect(member.req,leads,"POST",{companyName:"Bad"},404,origin);
 await expect(owner.req,leads,"POST",{companyName:"Bad",email:"not-an-email"},400,origin);
 const l=await db.crm_Leads.create({data:{lastName:"Mapped local",team_id:a.id,assigned_to:owner.user.id,opt_out:true,opt_in_verification_token:"SECRET-LEAD"}});
 const fl=await db.crm_Leads.create({data:{lastName:"Foreign mapped",team_id:b.id,assigned_to:owner.user.id}});
 await expect(owner.req,leads,"POST",{leadId:fl.id},404,origin);
 await expect(owner.req,leads,"POST",{leadId:l.id},201,origin);await expect(owner.req,leads,"POST",{leadId:l.id},201,origin);
 assert.equal(await db.crm_Lead_Pools_Leads.count({where:{pool:p.id,lead:l.id}}),1);
 await db.crm_Lead_Pools_Leads.create({data:{pool:p.id,lead:fl.id}});
 const ownerRows=(await(await expect(owner.req,leads,"GET",null,200)).json()).leads;
 assert.deepEqual(ownerRows.map(x=>x.id),[l.id]);assert.ok(!JSON.stringify(ownerRows).includes("SECRET-LEAD"));
 assert.deepEqual((await(await expect(member.req,leads,"GET",null,200)).json()).leads,[]);
 const candidate=(await(await expect(owner.req,leads,"POST",{companyName:"Company",firstName:"Local",lastName:"Candidate",email:email()},201,origin)).json()).id;
 const foreignCandidate=await db.crm_Lead_Candidates.create({data:{pool:foreignPrimary.id,companyName:"Other"}});
 await expect(owner.req,root+"/"+p.id+"/assign","POST",{assignments:[{candidateId:foreignCandidate.id,userId:owner.user.id}]},404,origin);
 await expect(owner.req,root+"/"+p.id+"/assign","POST",{assignments:[{candidateId:candidate,userId:foreign.user.id}]},403,origin);
 const conversion=(await(await expect(owner.req,root+"/"+p.id+"/assign","POST",{assignments:[{candidateId:candidate,userId:owner.user.id}]},200,origin)).json());assert.equal(conversion.results.length,1);
 const converted=await db.crm_Leads.findUnique({where:{id:conversion.results[0]}});assert.equal(converted.team_id,a.id);assert.equal(converted.opt_out,true);assert.equal(converted.opt_in_boolean,false);
 await expect(owner.req,root+"/"+p.id+"/assign","POST",{assignments:[{candidateId:candidate,userId:owner.user.id}]},200,origin);
 assert.equal(await db.crm_Lead_Pools_Leads.count({where:{pool:p.id,lead:converted.id}}),1);
 await expect(owner.req,root+"/"+p.id+"/email-blast","POST",{selectedContactIds:[candidate]},409,origin);
 await expect(admin.req,members+"?userId="+member.user.id,"DELETE",null,200,origin);
 await expect(member.req,root+"/"+p.id,"GET",null,404);
 await expect(owner.req,leads+"?leadId="+l.id,"DELETE",null,200,origin);assert.ok(await db.crm_Leads.findUnique({where:{id:l.id}}));
 const acc=await db.crm_Accounts.create({data:{v:0,name:"Manual account",team_id:a.id,assigned_to:owner.user.id,email:email()}});
 const otherAcc=await db.crm_Accounts.create({data:{v:0,name:"Foreign account",team_id:b.id,assigned_to:owner.user.id,email:email()}});
 await expect(owner.req,root+"/manual","POST",{name:"Bad manual",accounts:[otherAcc.id],contacts:[]},404,origin);
 const manual=(await(await expect(owner.req,root+"/manual","POST",{name:"Manual account pool",accounts:[acc.id],contacts:[]},200,origin)).json());
 const manual2=(await(await expect(owner.req,root,"POST",{name:"Copy source"},201,origin)).json());
 await expect(owner.req,root+"/"+manual2.id+"/leads","POST",{leadId:l.id},201,origin);
 const merge=(await(await expect(owner.req,root+"/merge","POST",{sourcePoolIds:[manual.id,manual2.id],name:"Merged",deleteOriginals:false},200,origin)).json());
 assert.equal(await db.crm_Lead_Pools_Leads.count({where:{pool:merge.pool.id}}),2);
 assert.ok(await db.crm_Lead_Pools.findUnique({where:{id:manual.id}}));
 await expect(owner.req,root+"/merge","POST",{sourcePoolIds:[manual.id,foreignPrimary.id],name:"Bad",deleteOriginals:false},404,origin);
 await expect(owner.req,root+"?poolId="+p.id+"&deleteAccounts=true","DELETE",null,409,origin);
 await expect(owner.req,root+"?poolId="+p.id,"DELETE",null,200,origin);
 assert.equal((await db.crm_Lead_Pools.findUnique({where:{id:p.id}})).status,"ARCHIVED");assert.ok(await db.crm_Lead_Candidates.findUnique({where:{id:candidate}}));
 await expect(owner.req,root+"/"+p.id,"GET",null,404);
 console.log("Lead pools: both stores separately scoped, member assignment/revocation, safe mapping/candidate conversion, opt-out and archive retention, manual list and non-destructive merge passed.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await crm.$disconnect();await prismadb.$disconnect()});
