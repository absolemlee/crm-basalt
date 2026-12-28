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
 const a=await db.team.create({data:{name:"Project scope A",slug:"project-scope-a-"+suffix(),subscription_plan:"STARTER"}}),b=await db.team.create({data:{name:"Project scope B",slug:"project-scope-b-"+suffix(),subscription_plan:"STARTER"}});
 const [owner,member,peer,admin,foreign]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id),fixture(a.id,"ADMIN"),fixture(b.id,"ADMIN")]);
 const root="/api/projects",origin={origin:base},anon=client();
 await expect(anon,root,"GET",null,401);
 await expect(owner.req,root,"POST",{title:"No",description:"No",team_id:b.id},400);
 await expect(owner.req,root,"POST",{title:"No",description:"No",visibility:"private"},403,{origin:"https://untrusted.example.invalid"});
 const created=(await(await expect(owner.req,root,"POST",{title:"Local project",description:"Private",visibility:"private",status:"ACTIVE",require_approval:true},200,origin)).json()).newBoard;
 const board=await db.boards.findUnique({where:{id:created.id}});assert.equal(board.team_id,a.id);assert.equal(board.user,owner.user.id);assert.equal(board.require_approval,true);
 const initial=await db.sections.findFirst({where:{board:board.id}});assert.ok(initial);
 assert.equal(await db.projectMember.count({where:{project:board.id,user:owner.user.id,role:"LEAD"}}),1);
 const remote=await db.boards.create({data:{title:"Remote",description:"External",v:0,team_id:b.id,user:foreign.user.id,sharedWith:[owner.user.id],status:"ACTIVE"}});
 const p=root+"/"+board.id,summary=p+"/summary",memberPath=p+"/members";
 await expect(peer.req,summary,"GET",null,404);await expect(foreign.req,summary,"GET",null,404);
 await expect(owner.req,root+"/"+remote.id+"/summary","GET",null,404);
 await expect(owner.req,p+"/brand","PATCH",{brand_logo_url:"https://tracker.example.invalid/x"},409,origin);
 await expect(owner.req,p+"/brand","PATCH",{brand_primary_color:"#123abc"},200,origin);
 await expect(peer.req,root,"PUT",{id:board.id,title:"No"},404,origin);
 await expect(owner.req,memberPath,"POST",{userId:foreign.user.id,role:"MEMBER"},404,origin);
 const membership=(await(await expect(owner.req,memberPath,"POST",{userId:member.user.id,role:"MEMBER"},201,origin)).json()).member;
 await expect(owner.req,memberPath,"POST",{userId:member.user.id,role:"LEAD"},409,origin);
 await expect(member.req,summary,"GET",null,200);
 await expect(member.req,memberPath,"POST",{userId:peer.user.id,role:"LEAD"},403,origin);
 await expect(member.req,p+"/watch","POST",{},200,origin);assert.ok((await db.boards.findUnique({where:{id:board.id}})).watchers.includes(member.user.id));
 await expect(peer.req,p+"/watch","POST",{},404,origin);
 await expect(member.req,root+"/sections/"+board.id,"POST",{title:"No"},403,origin);
 const section=(await(await expect(owner.req,root+"/sections/"+board.id,"POST",{title:"Review"},200,origin)).json()).newsecton;
 const remoteSection=await db.sections.create({data:{board:remote.id,title:"Remote",v:0,position:0}});
 await expect(owner.req,root+"/sections/reorder-sections","PUT",{list:[{id:section.id},{id:remoteSection.id}]},409,origin);
 await expect(owner.req,root+"/sections/reorder-sections","PUT",{list:[{id:section.id},{id:initial.id}]},200,origin);
 assert.equal((await db.sections.findUnique({where:{id:section.id}})).position,0);
 await expect(foreign.req,root+"/sections/update-title/"+section.id,"PUT",{newTitle:"No"},404,origin);
 await expect(owner.req,root+"/sections/update-title/"+section.id,"PUT",{newTitle:"Verified review"},200,origin);
 const task=await db.tasks.create({data:{v:0,title:"Retained task",position:0,priority:"MEDIUM",team_id:a.id,user:owner.user.id,section:section.id}});
 await expect(owner.req,root+"/sections/delete-section/"+section.id,"DELETE",null,409,origin);
 assert.ok(await db.tasks.findUnique({where:{id:task.id}}));
 await expect(owner.req,root+"/sections/delete-section/"+initial.id,"DELETE",null,200,origin);
 await expect(owner.req,memberPath+"/"+membership.id,"DELETE",null,200,origin);
 assert.ok(!(await db.boards.findUnique({where:{id:board.id}})).watchers.includes(member.user.id));
 await expect(member.req,summary,"GET",null,404);
 const list=(await(await expect(member.req,root,"GET",null,200)).json()).projects;assert.ok(!list.some(x=>x.id===board.id||x.id===remote.id));
 await expect(foreign.req,p,"DELETE",null,404,origin);
 await expect(owner.req,p,"DELETE",null,200,origin);
 assert.equal((await db.boards.findUnique({where:{id:board.id}})).status,"ARCHIVED");assert.ok(await db.tasks.findUnique({where:{id:task.id}}));
 await expect(owner.req,root+"/sections/"+board.id,"POST",{title:"No mutation"},409,origin);
 console.log("Project board roles, local member lifecycle, foreign shared project denial, safe section ordering/retention and archive passed.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
