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
 const a=await db.team.create({data:{name:"Task scope A",slug:"task-scope-a-"+suffix(),subscription_plan:"STARTER"}}),b=await db.team.create({data:{name:"Task scope B",slug:"task-scope-b-"+suffix(),subscription_plan:"STARTER"}});
 const [owner,member,peer,foreign]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id),fixture(b.id,"ADMIN")]);
 const root="/api/projects",tasks=root+"/tasks",origin={origin:base};
 const board=(await(await expect(owner.req,root,"POST",{title:"Task board",description:"Private",status:"ACTIVE"},200,origin)).json()).newBoard;
 const section=await db.sections.findFirst({where:{board:board.id}});
 const other=(await(await expect(owner.req,root,"POST",{title:"Other project",description:"Private",status:"ACTIVE"},200,origin)).json()).newBoard;
 const otherSection=await db.sections.findFirst({where:{board:other.id}});
 const mem=(await(await expect(owner.req,root+"/"+board.id+"/members","POST",{userId:member.user.id,role:"MEMBER"},201,origin)).json()).member;
 await expect(peer.req,tasks+"/create-task/"+board.id,"POST",{section:section.id},404,origin);
 await expect(owner.req,tasks+"/create-task/"+board.id,"POST",{section:otherSection.id},404,origin);
 await expect(owner.req,tasks+"/create-task/"+board.id,"POST",{section:section.id,user:foreign.user.id},404,origin);
 await expect(owner.req,tasks+"/create-task/"+board.id,"POST",{section:section.id,user:peer.user.id},404,origin);
 const task=await(await expect(owner.req,tasks+"/create-task/"+board.id,"POST",{section:section.id,user:member.user.id,title:"Assigned",priority:"normal",content:"Local"},200,origin)).json();
 assert.equal((await db.tasks.findUnique({where:{id:task.id}})).team_id,a.id);
 await expect(peer.req,tasks+"/"+task.id,"GET",null,404);
 await expect(foreign.req,tasks+"/"+task.id,"GET",null,404);
 const read=await(await expect(member.req,tasks+"/"+task.id,"GET",null,200)).json();assert.equal(read.assigned_user.id,member.user.id);assert.equal(read.assigned_user.password,undefined);
 await expect(member.req,tasks+"/update-task/"+task.id,"PUT",{user:owner.user.id},403,origin);
 await expect(member.req,tasks+"/update-task/"+task.id,"PUT",{title:"Spoof"},403,{origin:"https://evil.invalid"});
 await expect(member.req,tasks,"PUT",{id:task.id,section:otherSection.id},404,origin);
 await expect(member.req,tasks+"/addCommentToTask/"+task.id,"POST",{comment:"Local update",user:foreign.user.id},400,origin);
 await expect(member.req,tasks+"/addCommentToTask/"+task.id,"POST",{comment:"Local update"},200,origin);
 assert.equal((await db.tasksComments.findFirst({where:{task:task.id}})).user,member.user.id);
 await expect(member.req,tasks+"/mark-task-as-done/"+task.id,"POST",{},200,origin);
 assert.equal((await db.tasks.findUnique({where:{id:task.id}})).taskStatus,"COMPLETE");
 await expect(owner.req,tasks+"/update-kanban-position","PUT",{resourceSectionId:section.id,destinationSectionId:otherSection.id,resourceList:[],destinationList:[{id:task.id}]},404,origin);
 const deletion=await owner.req(tasks,{...payload("DELETE",{id:task.id},origin)});assert.equal(deletion.status,409);
 assert.equal(await db.tasksComments.count({where:{task:task.id}}),1);
 await expect(owner.req,root+"/"+board.id+"/members/"+mem.id,"DELETE",null,200,origin);
 await expect(member.req,tasks+"/"+task.id,"GET",null,404);
 const personal=await(await expect(peer.req,tasks+"/create-task","POST",{title:"Personal",user:peer.user.id},200,origin)).json();
 await expect(member.req,tasks+"/"+personal.id,"GET",null,404);
 assert.equal((await db.tasks.findUnique({where:{id:personal.id}})).section??null,null);
 console.log("Project tasks: current membership/assignee, scoped projections, comments, status, cross-project denial, retention and standalone privacy passed.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
