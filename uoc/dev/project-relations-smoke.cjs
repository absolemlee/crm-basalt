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
 const a=await db.team.create({data:{name:"Project relation A",slug:"rel-a-"+suffix(),subscription_plan:"STARTER"}}),b=await db.team.create({data:{name:"Project relation B",slug:"rel-b-"+suffix(),subscription_plan:"STARTER"}});
 const [owner,member,peer,foreign]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id),fixture(b.id,"ADMIN")]);
 const root="/api/projects",origin={origin:base},board=(await(await expect(owner.req,root,"POST",{title:"Project relation",description:"Private",status:"ACTIVE"},200,origin)).json()).newBoard;
 const other=(await(await expect(owner.req,root,"POST",{title:"Other project",description:"Private",status:"ACTIVE"},200,origin)).json()).newBoard;
 const section=await db.sections.findFirst({where:{board:board.id}}),otherSection=await db.sections.findFirst({where:{board:other.id}});
 const project=root+"/"+board.id,sets=project+"/button-sets",opps=project+"/opportunities";
 const mem=(await(await expect(owner.req,project+"/members","POST",{userId:member.user.id,role:"MEMBER"},201,origin)).json()).member;
 await expect(client(),sets,"GET",null,401);await expect(foreign.req,sets,"GET",null,404);await expect(peer.req,sets,"GET",null,404);
 const config={buttons:[{id:"first",label:"Book",href:"https://example.invalid/book",enabled:true,type:"primary"}],theme:{primary:"#123abc"}};
 await expect(member.req,sets,"POST",{name:"Default",isDefault:true,config},403,origin);
 await expect(owner.req,sets,"POST",{name:"Bad",isDefault:true,config:{buttons:[{id:"bad",label:"Bad",href:"javascript:alert(1)"}]}},400,origin);
 await expect(owner.req,sets,"POST",{name:"Bad",isDefault:true,config:{buttons:[{id:"bad",label:"Bad",href:"https://example.invalid/",iconUrl:"https://tracker.invalid/pixel"}]}},409,origin);
 const def=(await(await expect(owner.req,sets,"POST",{name:"Default",isDefault:true,config},201,origin)).json()).set;
 await expect(owner.req,sets,"POST",{name:"Extra",isDefault:true,config},409,origin);
 await expect(member.req,sets+"/"+def.id,"PATCH",{name:"Overwrite"},403,origin);
 await expect(owner.req,sets+"/"+def.id,"PATCH",{name:"Overwrite"},403,{origin:"https://evil.invalid"});
 const personal=(await(await expect(member.req,sets+"/"+def.id+"/duplicate","POST",{},201,origin)).json()).set;
 assert.equal(personal.owner,member.user.id);assert.equal(personal.isDefault,false);
 const ownList=(await(await expect(owner.req,sets,"GET",null,200)).json()).sets;assert.ok(!ownList.some(x=>x.id===personal.id));
 await expect(owner.req,sets+"/"+personal.id,"PATCH",{name:"Private overwrite"},404,origin);
 await expect(member.req,sets+"/"+personal.id,"PATCH",{name:"Mine",config},200,origin);
 await expect(owner.req,root+"/"+other.id+"/button-sets/"+def.id+"/duplicate","POST",{},404,origin);
 const opp=(await(await expect(member.req,opps,"POST",{title:"Scoped feature",category:"FEATURE_BUILDOUT",valueEstimate:200},200,origin)).json()).opportunity;
 await expect(peer.req,opps,"GET",null,404);await expect(foreign.req,opps,"GET",null,404);
 const task=await(await expect(owner.req,root+"/tasks/create-task/"+board.id,"POST",{title:"Local",section:section.id},200,origin)).json();
 const cross=await(await expect(owner.req,root+"/tasks/create-task/"+other.id,"POST",{title:"Other",section:otherSection.id},200,origin)).json();
 const link=opps+"/"+opp.id+"/link-task";
 await expect(member.req,link,"POST",{taskId:task.id},403,origin);
 await expect(owner.req,link,"POST",{taskId:cross.id},404,origin);
 await expect(owner.req,link,"POST",{taskId:task.id},200,origin);await expect(owner.req,link,"POST",{taskId:task.id},200,origin);
 assert.deepEqual((await db.project_Opportunities.findUnique({where:{id:opp.id}})).relatedTasksIDs,[task.id]);
 await db.project_Opportunities.update({where:{id:opp.id},data:{relatedTasksIDs:[task.id,cross.id]}});
 const safe=(await(await expect(owner.req,opps,"GET",null,200)).json()).opportunities.find(x=>x.id===opp.id);assert.deepEqual(safe.relatedTasksIDs,[task.id]);assert.equal(safe.invoiceIDs,undefined);
 const unlinked=await owner.req(link,payload("DELETE",{taskId:task.id},origin));assert.equal(unlinked.status,200);
 const pool=await crm.crm_Lead_Pools.create({data:{name:"Local pool",user:owner.user.id,team_id:a.id,status:"ACTIVE",icpConfig:{},assigned_members:[]}});
 const foreignPool=await crm.crm_Lead_Pools.create({data:{name:"Foreign pool",user:owner.user.id,team_id:b.id,status:"ACTIVE",icpConfig:{},assigned_members:[]}});
 const poolPath="/api/crm/leads/pools/"+pool.id,foreignPath="/api/crm/leads/pools/"+foreignPool.id;
 await expect(member.req,poolPath+"/assign-project","PATCH",{projectId:board.id},404,origin);
 await expect(owner.req,foreignPath+"/assign-project","PATCH",{projectId:board.id},404,origin);
 await expect(owner.req,poolPath+"/assign-button-set","PATCH",{projectId:board.id,buttonSetId:def.id},200,origin);
 assert.equal((await crm.crm_Lead_Pools.findUnique({where:{id:pool.id}})).icpConfig.assignedButtonSetId,def.id);
 await expect(owner.req,poolPath+"/assign-project","PATCH",{projectId:other.id},200,origin);
 assert.equal((await crm.crm_Lead_Pools.findUnique({where:{id:pool.id}})).icpConfig.assignedButtonSetId,null);
 const lead=await crm.crm_Leads.create({data:{lastName:"Brand lead",team_id:a.id,assigned_to:owner.user.id}});
 await crm.crm_Lead_Pools_Leads.create({data:{pool:pool.id,lead:lead.id}});
 await expect(peer.req,"/api/crm/leads/brand/"+lead.id,"GET",null,404);
 const brand=(await(await expect(owner.req,"/api/crm/leads/brand/"+lead.id,"GET",null,200)).json());assert.equal(brand.projectId,other.id);assert.equal(brand.brand_logo_url,null);
 await expect(owner.req,project+"/members/"+mem.id,"DELETE",null,200,origin);
 await expect(member.req,sets+"/"+personal.id,"PATCH",{name:"Revoked"},404,origin);
 console.log("Project relations: private/default sets, unsafe config denial, scoped opportunities and task links, CRM pool and brand provenance, revocation passed.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await crm.$disconnect();await prismadb.$disconnect()});
