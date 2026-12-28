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
const {storageBinding,storePrivateAsset,authorizedAsset,assetBytes,keyFromReference,validatedFile}=require('../../lib/private-storage.ts');
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{id:"111111111111111111111111",name:'Storage A',slug:'storage-a-'+suffix()}}),b=await db.team.create({data:{name:'Storage B',slug:'storage-b-'+suffix()}});
 const [owner,peer,admin,foreign,viewer]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id,'ADMIN'),fixture(b.id,'ADMIN'),fixture(a.id,'VIEWER')]);
 const actor=await resolveMailboxActor(owner.user.id),peerActor=await resolveMailboxActor(peer.user.id),adminActor=await resolveMailboxActor(admin.user.id);
 assert.ok(actor&&peerActor&&adminActor);
 const cfg=storageBinding(a.id),config=JSON.parse(process.env.UOC_STORAGE_MAP);assert.ok(cfg);assert.equal(storageBinding(b.id),null);
 assert.equal(storageBinding(a.id, JSON.stringify({...config,[b.id]:config[a.id]})),null);
 assert.equal(storageBinding(a.id, JSON.stringify({[a.id]:{...config[a.id],endpoint:'http://127.0.0.1'}})),null);
 const textFile=new File(['Synthetic private bytes'],'private.txt',{type:'text/plain'});
 const upload=await validatedFile(textFile);
 await assert.rejects(()=>validatedFile(new File(['<svg></svg>'],'bad.svg',{type:'image/svg+xml'})),e=>e.status===400);
 await assert.rejects(()=>validatedFile(new File(['not raster'],'fake.png',{type:'image/png'})),e=>e.status===400);
 await assert.rejects(()=>validatedFile(new File(['no pdf'],'fake.pdf',{type:'application/pdf'})),e=>e.status===400);
 const sharp=require('sharp');const png=await sharp({create:{width:20,height:20,channels:3,background:'red'}}).png().toBuffer();
 const avatar=await validatedFile(new File([png],'avatar.png',{type:'image/png'}),true);assert.equal(avatar.mime,'image/jpeg');assert.equal((await sharp(avatar.buffer).metadata()).format,'jpeg');
 const bucket=new Map();const put=async(c,key,input)=>{assert.equal(c.namespace,cfg.namespace);assert.ok(key.startsWith('uoc-private/'+a.id+'/'+owner.user.id+'/'));assert.ok(!bucket.has(key));bucket.set(key,Buffer.from(input.buffer));};
 const read=async(c,key)=>{assert.equal(c.namespace,cfg.namespace);return bucket.get(key);};
 const good=await storePrivateAsset(actor,upload,'DOCUMENT',put);
 assert.ok(good.document.id);assert.equal(good.document.team_id,a.id);assert.equal(good.document.created_by_user,owner.user.id);
 const key=keyFromReference(good.url);assert.ok(key);assert.equal((await assetBytes(actor,key,read)).buffer.toString(),'Synthetic private bytes');
 await assert.rejects(()=>assetBytes(peerActor,key,read),e=>e.status===404);
 assert.equal((await assetBytes(adminActor,key,read)).buffer.toString(),'Synthetic private bytes');
 await assert.rejects(()=>assetBytes(actor,key,async()=>Buffer.from('corrupted')),e=>e.status===503);
 await db.documents.update({where:{id:good.document.id},data:{assigned_user:peer.user.id}});
 await assert.rejects(()=>authorizedAsset(peerActor,key),e=>e.status===404);
 const avatarResult=await storePrivateAsset(actor,avatar,'AVATAR',put);
 const avatarKey=keyFromReference(avatarResult.url);assert.ok(avatarKey);
 assert.equal((await db.users.findUnique({where:{id:owner.user.id}})).avatar,avatarResult.url);
 assert.equal((await assetBytes(peerActor,avatarKey,read)).asset.mime,'image/jpeg');
 const link='/api/blobs/signed-url';
 await expect(client(),link,'POST',{key},401);await expect(viewer.req,link,'POST',{key},401);await expect(peer.req,link,'POST',{key},404);await expect(foreign.req,link,'POST',{key},404);
 await expect(owner.req,link,'POST',{key},403,{'sec-fetch-site':'cross-site'});
 await expect(owner.req,link,'POST',{url:'https://untrusted.invalid/private'},404);
 const valid=await expect(owner.req,link,'POST',{url:good.url,ttlSeconds:604800},200);assert.match(valid.headers.get('cache-control')||'',/no-store/);assert.equal((await valid.json()).url,good.url);
 await expect(admin.req,link,'POST',{key},200);await expect(peer.req,link,'POST',{key:avatarKey},200);await expect(foreign.req,link,'POST',{key:avatarKey},404);
 await expect(client(),good.url,'GET',null,401);await expect(peer.req,good.url,'GET',null,404);await expect(foreign.req,good.url,'GET',null,404);
 const redirect='/api/images/presign?url='+encodeURIComponent(good.url);
 await expect(client(),redirect,'GET',null,401);await expect(peer.req,redirect,'GET',null,404);const red=await expect(owner.req,redirect,'GET',null,302);assert.equal(red.headers.get('location'),good.url);
 await expect(owner.req,'/api/images/presign?url=https://untrusted.invalid','GET',null,404);
 const legacy=await db.documents.create({data:{document_name:'Legacy',team_id:a.id,created_by_user:owner.user.id,document_file_mimeType:'text/plain',document_file_url:'https://legacy.invalid/bucket/private',key:'legacy-private',status:'ACTIVE'}});
 await expect(owner.req,link,'POST',{key:legacy.key},404);
 await expect(peer.req,'/api/documents/'+good.document.id,'DELETE',null,409); // assigned metadata allows review but never deletes
 await expect(foreign.req,'/api/documents/'+good.document.id,'DELETE',null,404);
 await expect(owner.req,'/api/documents/'+good.document.id,'DELETE',null,409);assert.ok(await db.documents.findUnique({where:{id:good.document.id}}));
 const form=(file=textFile)=>{const f=new FormData();f.append('file',file);return f;};
 const send=async(req,url,file,status,extra={})=>{const r=await req(url,{method:'POST',body:form(file),headers:extra});assert.equal(r.status,status,(await r.clone().text()).slice(0,300));};
 await send(client(),'/api/documents/upload',textFile,401);await send(viewer.req,'/api/upload',textFile,401);await send(owner.req,'/api/upload?context=invoice',textFile,409);await send(owner.req,'/api/documents/upload',textFile,403,{'sec-fetch-site':'cross-site'});
 await send(owner.req,'/api/documents/upload',new File(['<svg/>'],'bad.svg',{type:'image/svg+xml'}),400);await send(foreign.req,'/api/upload',textFile,409);
 await expect(client(),'/api/upload/cron','POST',{},401);
 const cron=await fetch(base+'/api/upload/cron',{method:'POST',headers:{authorization:'Bearer '+process.env.CRON_SECRET,'content-type':'application/json'},body:'{}'});assert.equal(cron.status,409);
 const project=await db.boards.create({data:{v:1,title:'Foreign storage board',description:'Synthetic',team_id:b.id,user:foreign.user.id}});
 await send(owner.req,'/api/projects/'+project.id+'/upload-document',textFile,404);await send(foreign.req,'/api/projects/'+project.id+'/upload-document',textFile,409);
 await assert.rejects(()=>storePrivateAsset(actor,upload,'DOCUMENT',async()=>{throw Error('uncertain');}),e=>e.status===503);
 const pending=await db.uocStoredAsset.findFirst({where:{teamId:a.id,state:'REVIEW_REQUIRED'}});assert.ok(pending);assert.equal(pending.documentId,null);
 await expect(owner.req,link,'POST',{key:pending.objectKey},404);
 const oversized={...upload,buffer:Buffer.alloc(1024,1)};await assert.rejects(()=>storePrivateAsset(actor,oversized,'DOCUMENT',put),e=>e.status===429);
 await db.users.update({where:{id:owner.user.id},data:{session_version:{increment:1}}});
 await expect(owner.req,link,'POST',{key},401);await assert.rejects(()=>assetBytes(actor,key,read),e=>e.status===401);
 console.log('Private storage: real HTTP role/origin/tenant and owner link, arbitrary legacy/foreign URL rejection, no anonymous proxy, mocked isolated upload/read integrity, raster validation, uncertain retention, daily cap and revocation passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
