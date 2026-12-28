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
const {resolveMailboxActor}=require('../../lib/mailbox-sync.ts');
const {storePrivateAsset,validatedFile,keyFromReference,assetBytes}=require('../../lib/private-storage.ts');
const {indexPrivateText,searchPrivateText,relatedDocuments}=require('../../lib/document-policy.ts');
const {linkProjectDocument}=require('../../lib/project-document-policy.ts');
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{id:"222222222222222222222222",name:'Document A',slug:'document-a-'+suffix()}}),b=await db.team.create({data:{name:'Document B',slug:'document-b-'+suffix()}});
 const [owner,member,peer,admin,foreign,viewer]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id),fixture(a.id,'ADMIN'),fixture(b.id,'ADMIN'),fixture(a.id,'VIEWER')]);
 const actor=await resolveMailboxActor(owner.user.id),memberActor=await resolveMailboxActor(member.user.id);
 const project=await db.boards.create({data:{v:1,title:'Local project',description:'Synthetic',team_id:a.id,user:owner.user.id}});
 const second=await db.boards.create({data:{v:1,title:'Second project',description:'Synthetic',team_id:a.id,user:owner.user.id}});
 const remote=await db.boards.create({data:{v:1,title:'Foreign project',description:'Synthetic',team_id:b.id,user:foreign.user.id}});
 const membership=await db.projectMember.create({data:{project:project.id,user:member.user.id,role:"MEMBER",assignedBy:owner.user.id}});
 const mk=(u,name,extra={})=>db.documents.create({data:{document_name:name,team_id:u.user.team_id,created_by_user:u.user.id,document_file_mimeType:'text/plain',document_file_url:'https://legacy.invalid/private',key:'old-raw-key',status:'ACTIVE',...extra}});
 const [legacy,legacyPeer,legacyForeign]=await Promise.all([mk(owner,'Legacy local'),mk(peer,'Peer secret'),mk(foreign,'Foreign secret')]);
 const bucket=new Map(),put=async(c,key,input)=>{assert.equal(c.bucket,'isolated-b');bucket.set(key,Buffer.from(input.buffer));},read=async(c,key)=>bucket.get(key);
 const upload=async(text,projectId)=>storePrivateAsset(actor,await validatedFile(new File([text],'safe.txt',{type:'text/plain'})),'DOCUMENT',put,projectId);
 const first=await upload('orchid verified text'),secondDoc=await upload('orchid unshared text'),projectUpload=await upload('project atomic text',second.id);
 const doc=first.document,key=keyFromReference(first.url),projectPath='/api/projects/'+project.id+'/documents';
 assert.equal(await db.uocProjectDocumentLink.count({where:{documentId:projectUpload.document.id,projectId:second.id}}),1);
 await expect(client(),'/api/documents','GET',null,401);await expect(viewer.req,'/api/documents','GET',null,401);
 const listed=(await(await expect(owner.req,'/api/documents','GET',null,200)).json()).documents;
 assert.ok(listed.some(d=>d.id===legacy.id&&d.document_file_url===''&&d.key===null));assert.ok(listed.some(d=>d.id===doc.id&&d.document_file_url===first.url));
 assert.ok(!JSON.stringify(listed).includes('legacy.invalid')&&!JSON.stringify(listed).includes('Peer secret')&&!JSON.stringify(listed).includes('Foreign secret')&&!JSON.stringify(listed).includes('password'));
 await expect(peer.req,projectPath,'GET',null,404);await expect(foreign.req,projectPath,'GET',null,404);await expect(owner.req,'/api/projects/'+remote.id+'/documents','GET',null,404);
 assert.deepEqual((await(await expect(member.req,projectPath,'GET',null,200)).json()).documents,[]);
 await expect(member.req,projectPath,'POST',{documentId:doc.id},404);
 await expect(owner.req,projectPath,'POST',{documentId:legacyForeign.id},404);await expect(owner.req,projectPath,'POST',{documentId:legacy.id},409);
 await expect(owner.req,projectPath,'POST',{documentId:doc.id},403,{'sec-fetch-site':'cross-site'});
 await expect(owner.req,'/api/projects/'+remote.id+'/documents','POST',{documentId:doc.id},404);
 await expect(member.req,'/api/blobs/signed-url','POST',{key},404);
 const linked=await(await expect(owner.req,projectPath,'POST',{documentId:doc.id},200)).json();
 assert.equal(linked.document.id,doc.id);assert.equal(linked.document.assigned_user,owner.user.id);
 await expect(owner.req,projectPath,'POST',{documentId:doc.id},200);
 const l=await db.uocProjectDocumentLink.findUnique({where:{projectId_documentId:{projectId:project.id,documentId:doc.id}}});
 assert.equal(await db.tasks.count({where:{id:l.taskId,team_id:a.id}}),1);
 assert.deepEqual((await db.documents.findUnique({where:{id:doc.id}})).tasksIDs,[l.taskId]);
 const projectRows=(await(await expect(member.req,projectPath,'GET',null,200)).json()).documents;
 assert.deepEqual(projectRows.map(d=>d.id),[doc.id]);assert.equal(projectRows[0].document_file_url,first.url);
 await expect(member.req,'/api/blobs/signed-url','POST',{key},200);assert.equal((await assetBytes(memberActor,key,read)).buffer.toString(),'orchid verified text');
 await expect(peer.req,'/api/blobs/signed-url','POST',{key},404);
 // Corrupt foreign task/document association cannot grant project visibility.
 await db.documents.update({where:{id:legacyForeign.id},data:{tasksIDs:[l.taskId]}});
 assert.deepEqual((await(await expect(owner.req,projectPath,'GET',null,200)).json()).documents.map(d=>d.id),[doc.id]);
 const summary=await indexPrivateText(actor,doc.id,read);assert.equal(summary.status,'indexed');await indexPrivateText(actor,secondDoc.document.id,read);
 await assert.rejects(()=>indexPrivateText(memberActor,doc.id,read),e=>e.status===403);
 const search='/api/documents/search',ingest='/api/documents/ingest';
 await expect(client(),search,'POST',{query:'orchid'},401);await expect(viewer.req,search,'POST',{query:'orchid'},401);
 await expect(owner.req,search,'POST',{query:'orchid',teamId:b.id},400);await expect(owner.req,ingest,'POST',{documentId:doc.id,teamId:b.id},400);
 await expect(peer.req,search,'POST',{query:'orchid',documentIds:[doc.id]},404);
 await expect(foreign.req,search,'POST',{query:'orchid',documentIds:[doc.id]},404);
 await expect(owner.req,ingest,'POST',{documentId:legacy.id},404);
 const matches=await(await expect(member.req,search,'POST',{query:'orchid'},200)).json();
 assert.equal(matches.mode,'local-text');assert.deepEqual(matches.results.map(x=>x.documentId),[doc.id]);assert.match(matches.results[0].content,/orchid verified text/);
 assert.deepEqual((await(await expect(peer.req,search,'POST',{query:'orchid'},200)).json()).results,[]);
 // Old text chunks and raw URL metadata never become trusted index.
 await db.crm_Document_Chunks.create({data:{document_id:legacyForeign.id,team_id:a.id,chunk_index:0,content:'orchid corrupt foreign text',embedding:[1],metadata:{documentName:'Foreign secret'}}});
 assert.ok(!(await searchPrivateText(actor,'orchid')).some(x=>x.content.includes('corrupt foreign')));
 const account=await db.crm_Accounts.create({data:{v:1,name:'Local account',team_id:a.id,assigned_to:owner.user.id}});
 const foreignAccount=await db.crm_Accounts.create({data:{v:1,name:'Other account',team_id:b.id,assigned_to:foreign.user.id}});
 await db.documents.update({where:{id:doc.id},data:{accountsIDs:[account.id,foreignAccount.id]}});
 assert.equal((await relatedDocuments(actor,'account',account.id)).length,1);assert.deepEqual(await relatedDocuments(actor,'account',foreignAccount.id),[]);
 await db.projectMember.delete({where:{id:membership.id}});
 await expect(member.req,projectPath,'GET',null,404);await expect(member.req,'/api/blobs/signed-url','POST',{key},404);
 assert.deepEqual((await(await expect(member.req,search,'POST',{query:'orchid'},200)).json()).results,[]);
 await db.users.update({where:{id:owner.user.id},data:{session_version:{increment:1}}});await expect(owner.req,projectPath,'GET',null,401);await expect(owner.req,search,'POST',{query:'orchid'},401);
 console.log('Project documents: scoped metadata/read, private registry projection, transactional project upload and idempotent link, explicit current membership download and removal, local text indexing/search, corrupt foreign relations and legacy chunks denied, session revocation passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
