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
 const a=await db.team.create({data:{name:"Import A",slug:"import-a-"+suffix(),subscription_plan:"STARTER"}});
 const b=await db.team.create({data:{name:"Import B",slug:"import-b-"+suffix(),subscription_plan:"STARTER"}});
 const [owner,peer,admin,foreign]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id,"ADMIN"),fixture(b.id)]);
 const root="/api/crm/leads/pools",imp=root+"/import",auto="/api/crm/leads/autogen",origin={origin:base};
 const p=await(await expect(owner.req,root,"POST",{name:"Primary import"},201,origin)).json();
 const separate=await crm.crm_Lead_Pools.create({data:{name:"Separate import",team_id:a.id,user:owner.user.id,status:"ACTIVE",assigned_members:[peer.user.id]}});
 const other=await crm.crm_Lead_Pools.create({data:{name:"Foreign import",team_id:b.id,user:foreign.user.id,status:"ACTIVE",assigned_members:[owner.user.id]}});
 const csv=(name="Example",mail=email())=>"Company,Name,Email,Phone,Unused\n"+name+",Contact,"+mail+",1234,Not imported";
 const map={Company:"companyName",Name:"fullName",Email:"email",Phone:"phone"};
 async function upload(req,path,data,status,options={}){
  const form=new FormData();form.append("file",new Blob([data]),options.filename||"source.csv");
  for(const [k,v] of Object.entries(options.fields||{}))form.append(k,v);
  const r=await req(imp+path,{method:"POST",body:form,headers:options.headers||origin});assert.equal(r.status,status,path+" "+await r.clone().text());return r.json();
 }
 async function preview(req,pid,status=200,data=csv(),fields={}){
  return upload(req,"/preview",data,status,{fields:{poolId:pid,columnMap:JSON.stringify(map),...fields}});
 }
 await upload(client(),"/scan",csv(),401);
 await upload(owner.req,"/scan",csv(),403,{headers:{origin:"https://evil.invalid"}});
 await upload(owner.req,"/scan",csv(),400,{filename:"source.xlsx"});
 await upload(owner.req,"/scan","__proto__,email\nfoo,bar",400);
 await upload(owner.req,"/scan","Company\n"+"x\n".repeat(51),400);
 const scan=await upload(owner.req,"/scan",csv(),200);assert.equal(scan.totalRows,1);assert.ok(scan.mappings.some(x=>x.crmField==="email"));
 await preview(owner.req,other.id,404);await preview(peer.req,separate.id,404);
 await preview(owner.req,p.id,400,csv(),{columnMap:JSON.stringify({Company:"team_id"})});
 const primary=await preview(owner.req,p.id);const input={reviewId:primary.reviewId,reviewRows:primary.reviewRows};
 assert.deepEqual(primary.mapping.unmappedColumns,["Unused"]);
 assert.equal(await db.crm_Lead_Candidates.count({where:{pool:p.id}}),0);
 const receipt=await db.uocPoolImport.findUnique({where:{id:primary.reviewId}});
 assert.ok(receipt.digest);assert.ok(!JSON.stringify(receipt).includes(primary.reviewRows[0].email));
 await expect(peer.req,imp+"/commit","POST",input,404,origin);await expect(foreign.req,imp+"/commit","POST",input,404,origin);
 await expect(owner.req,imp+"/commit","POST",{...input,poolId:other.id},400,origin);
 await expect(owner.req,imp+"/commit","POST",{...input,reviewRows:[{...input.reviewRows[0],email:email()}]},409,origin);
 await expect(owner.req,imp+"/commit","POST",input,200,origin);await expect(owner.req,imp+"/commit","POST",input,200,origin);
 const c=await db.crm_Lead_Candidates.findFirst({where:{pool:p.id}});assert.ok(c);assert.equal(await db.crm_Lead_Candidates.count({where:{pool:p.id}}),1);
 const contact=await db.crm_Contact_Candidates.findFirst({where:{leadCandidate:c.id}});assert.equal(contact.emailStatus,"UNKNOWN");
 assert.equal(await db.crm_Accounts.count({where:{team_id:a.id}}),0);assert.equal(await db.crm_Leads.count({where:{team_id:a.id}}),0);
 const duplicate=await preview(owner.req,p.id,200,csv("Example"));await expect(owner.req,imp+"/commit","POST",{reviewId:duplicate.reviewId,reviewRows:duplicate.reviewRows},409,origin);
 const stale=await preview(owner.req,p.id,200,csv("Stale"));await expect(owner.req,root+"/"+p.id,"PATCH",{name:"Changed"},200,origin);
 await expect(owner.req,imp+"/commit","POST",{reviewId:stale.reviewId,reviewRows:stale.reviewRows},409,origin);
 const expired=await preview(owner.req,p.id,200,csv("Expired"));await db.uocPoolImport.update({where:{id:expired.reviewId},data:{expiresAt:new Date(0)}});
 await expect(owner.req,imp+"/commit","POST",{reviewId:expired.reviewId,reviewRows:expired.reviewRows},409,origin);
 const sep=await preview(owner.req,separate.id,200,csv("Separate"));await expect(owner.req,imp+"/commit","POST",{reviewId:sep.reviewId,reviewRows:sep.reviewRows},200,origin);
 assert.equal(await crm.crm_Lead_Candidates.count({where:{pool:separate.id}}),1);assert.equal(await db.crm_Lead_Candidates.count({where:{pool:separate.id}}),0);
 const fresh=await upload(owner.req,"/preview",csv("Fresh"),200,{fields:{newPoolName:"New review",columnMap:JSON.stringify(map)}});
 const newPool=await(await expect(owner.req,imp+"/commit","POST",{reviewId:fresh.reviewId,reviewRows:fresh.reviewRows},200,origin)).json();
 assert.equal((await db.crm_Lead_Pools.findUnique({where:{id:newPool.poolId}})).team_id,a.id);
 const job=await crm.crm_Lead_Gen_Jobs.create({data:{pool:separate.id,user:owner.user.id,status:"RUNNING",logs:[{msg:"SECRET_LOG"}],counters:{secret:"SECRET_COUNTER"}}});
 const foreignJob=await crm.crm_Lead_Gen_Jobs.create({data:{pool:other.id,user:foreign.user.id,status:"RUNNING"}});
 const badJob=await crm.crm_Lead_Gen_Jobs.create({data:{pool:separate.id,user:foreign.user.id,status:"RUNNING"}});
 await expect(owner.req,auto+"/status/"+foreignJob.id,"GET",null,404);await expect(owner.req,auto+"/status/"+badJob.id,"GET",null,404);
 const status=await(await expect(peer.req,auto+"/status/"+job.id,"GET",null,200)).json();assert.ok(!JSON.stringify(status).includes("SECRET_"));
 const list=await(await expect(owner.req,auto+"/jobs","GET",null,200)).json();assert.ok(list.jobs.some(x=>x.id===job.id));assert.ok(!list.jobs.some(x=>x.id===foreignJob.id||x.id===badJob.id));
 await expect(peer.req,auto+"/control/"+job.id,"POST",{action:"stop"},404,origin);
 await expect(owner.req,auto+"/control/"+job.id,"POST",{action:"pause"},200,origin);
 await expect(owner.req,auto+"/control/"+job.id,"POST",{action:"resume"},409,origin);
 await expect(admin.req,auto+"/control/"+job.id,"POST",{action:"stop"},200,origin);
 assert.equal((await crm.crm_Lead_Gen_Jobs.findUnique({where:{id:job.id}})).status,"STOPPED");
 await expect(owner.req,auto,"POST",{},409,origin);await expect(owner.req,auto+"/run/"+job.id,"POST",{},409,origin);
 await expect(owner.req,imp+"/analyze","POST",{},409,origin);await expect(owner.req,"/api/crm/leads/parse-icp","POST",{},409,origin);
 const leads=await Promise.all([db.crm_Leads.create({data:{team_id:a.id,assigned_to:owner.user.id,lastName:"Mine",email:email(),opt_out:false}}),db.crm_Leads.create({data:{team_id:b.id,assigned_to:owner.user.id,lastName:"Foreign",email:email(),opt_out:false}}),db.crm_Leads.create({data:{team_id:a.id,assigned_to:peer.user.id,lastName:"Peer",email:email(),opt_out:false}})]);
 const elig=await(await expect(owner.req,"/api/crm/leads/eligibility","POST",{leadIds:leads.map(x=>x.id)},200,origin)).json();assert.deepEqual(elig.perLead.map(x=>x.id),[leads[0].id]);
 await db.users.update({where:{id:owner.user.id},data:{session_version:{increment:1}}});
 await expect(owner.req,auto+"/jobs","GET",null,401);
 console.log("Reviewed CSV: bounded local mapping, digest and expiry, same-store commit/replay, tamper/foreign/peer rejection, no CRM merge or consent; job authorization and non-execution verified.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await crm.$disconnect();});
