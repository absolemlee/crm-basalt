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


const {resolveMailboxActor}=require('../../lib/mailbox-sync.ts');
const {storePrivateAsset,validatedFile}=require('../../lib/private-storage.ts');
const {taskComments}=require('../../lib/project-task-boundary.ts');
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.findUnique({where:{id:"222222222222222222222222"}}),b=await db.team.create({data:{name:"CRM task foreign",slug:"crm-task-b-"+suffix(),subscription_plan:"STARTER"}});
 assert.ok(a);
 const [owner,collab,peer,foreign]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id),fixture(b.id,"ADMIN")]);
 const account=await db.crm_Accounts.create({data:{v:0,name:"Local task account",team_id:a.id,assigned_to:owner.user.id,createdBy:collab.user.id,status:"Active"}});
 const remote=await db.crm_Accounts.create({data:{v:0,name:"Remote account",team_id:b.id,assigned_to:foreign.user.id,status:"Active"}});
 const create="/api/crm/account/"+account.id+"/task/create",root="/api/crm/tasks",origin={origin:base};
 const body={title:"Follow up",content:"Synthetic CRM task",priority:"normal",user:owner.user.id,account:account.id};
 await expect(client(),root,"GET",null,401);await expect(peer.req,create,"POST",body,404,origin);
 await expect(owner.req,create,"POST",{...body,account:remote.id},409,origin);
 await expect(owner.req,create,"POST",{...body,user:foreign.user.id},404,origin);
 await expect(owner.req,create,"POST",{...body,user:peer.user.id},404,origin);
 await expect(owner.req,create,"POST",body,403,{origin:"https://evil.invalid"});
 const task=await(await expect(collab.req,create,"POST",body,200,origin)).json();
 const row=await db.crm_Accounts_Tasks.findUnique({where:{id:task.id}});assert.equal(row.team_id,a.id);assert.equal(row.account,account.id);assert.equal(row.createdBy,collab.user.id);assert.equal(row.user,owner.user.id);
 await expect(peer.req,root+"/"+task.id,"GET",null,404);await expect(foreign.req,root+"/"+task.id,"GET",null,404);
 const project=await db.tasks.create({data:{id:task.id,v:0,position:0,title:"Unrelated project task",team_id:a.id,user:owner.user.id,createdBy:owner.user.id,priority:"normal"}});
 await db.tasksComments.create({data:{v:0,task:task.id,user:owner.user.id,comment:"Ambiguous old comment"}});
 await expect(owner.req,"/api/projects/tasks/addCommentToTask/"+project.id,"POST",{comment:"Project comment"},200,origin);
 await expect(owner.req,root+"/addCommentToTask/"+task.id,"POST",{comment:"CRM comment"},200,origin);
 const read=(await(await expect(owner.req,root+"/"+task.id,"GET",null,200)).json());assert.deepEqual(read.comments.map(x=>x.comment),["CRM comment"]);assert.equal(read.task.assigned_user.password,undefined);
 const actor=await resolveMailboxActor(owner.user.id),projectComments=await taskComments(actor,task.id);assert.deepEqual(projectComments.map(x=>x.comment),["Project comment"]);
 const docs=root+"/"+task.id+"/documents";
 const upload=await storePrivateAsset(actor,await validatedFile(new File(["crm task synthetic document"],"task.txt",{type:"text/plain"})),"DOCUMENT",async()=>{});
 const docId=upload.document.id;
 await expect(peer.req,docs,"POST",{documentId:docId},404,origin);
 await expect(collab.req,docs,"POST",{documentId:docId},404,origin);
 await expect(owner.req,docs,"POST",{documentId:docId},200,origin);await expect(owner.req,docs,"POST",{documentId:docId},200,origin);
 assert.equal(await db.uocCrmTaskDocumentLink.count({where:{taskId:task.id,documentId:docId}}),1);
 const linked=(await(await expect(owner.req,docs,"GET",null,200)).json()).documents;assert.deepEqual(linked.map(x=>x.id),[docId]);assert.ok(linked[0].document_file_url.startsWith("/api/media/"));assert.equal(linked[0].key,null);
 assert.deepEqual((await(await expect(collab.req,docs,"GET",null,200)).json()).documents,[]);
 const loose=await db.documents.create({data:{document_name:"Legacy unsafe",document_file_mimeType:"text/plain",document_file_url:"https://legacy.invalid",team_id:a.id,created_by_user:owner.user.id,crm_accounts_tasksIDs:[task.id],status:"ACTIVE"}});
 assert.ok(!(await(await expect(owner.req,docs,"GET",null,200)).json()).documents.some(x=>x.id===loose.id));
 await expect(owner.req,docs,"POST",{documentId:loose.id},404,origin);
 const unlink=await owner.req(docs,payload("DELETE",{documentId:docId},origin));assert.equal(unlink.status,200);assert.equal(await db.uocCrmTaskDocumentLink.count({where:{taskId:task.id,documentId:docId}}),0);
 assert.ok(await db.documents.findUnique({where:{id:docId}}));
 await expect(owner.req,docs,"POST",{documentId:docId},200,origin);
 const inaccessible=await db.crm_Accounts_Tasks.create({data:{v:0,title:"Cross tenant relation",priority:"normal",team_id:a.id,account:remote.id,user:owner.user.id}});
 await expect(owner.req,root+"/"+inaccessible.id,"GET",null,404);
 const removed=await owner.req(root,payload("DELETE",{id:task.id},origin));assert.equal(removed.status,200);
 assert.ok((await db.crm_Accounts_Tasks.findUnique({where:{id:task.id}})).uocArchivedAt);
 assert.equal(await db.tasksComments.count({where:{task:task.id,uocTaskKind:"CRM_ACCOUNT"}}),1);
 assert.equal(await db.uocCrmTaskDocumentLink.count({where:{taskId:task.id,documentId:docId}}),1);
 await expect(owner.req,root+"/addCommentToTask/"+task.id,"POST",{comment:"Archived edit"},409,origin);
 assert.ok(!(await(await expect(owner.req,root,"GET",null,200)).json()).tasks.some(x=>x.id===task.id));
 await db.crm_Accounts.update({where:{id:account.id},data:{assigned_to:peer.user.id}});
 await expect(owner.req,root+"/"+task.id,"GET",null,404);
 console.log("CRM account tasks: tenant/account/assignee, origin, explicit cross-model comment discrimination, verified private documents, archive retention and account access revocation passed.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
