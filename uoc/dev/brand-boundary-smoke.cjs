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
const {storePrivateAsset,validatedFile}=require('../../lib/private-storage.ts');
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.findUnique({where:{id:"222222222222222222222222"}}),b=await db.team.create({data:{name:"Foreign brand",slug:"brand-b-"+suffix()}});
 assert.ok(a);
 const [owner,peer,admin,foreign,viewer]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id,"ADMIN"),fixture(b.id,"ADMIN"),fixture(a.id,"VIEWER")]);
 const [local,remote]=await Promise.all([db.teamBrandIdentity.create({data:{team_id:a.id,company_name:"Local brand",is_default:true,logo_url:"https://legacy.invalid/logo",signature_html:'<img src="https://legacy.invalid/img"><b>Local signature</b>'}}),db.teamBrandIdentity.create({data:{team_id:b.id,company_name:"Foreign brand secret",is_default:true,resource_links:[{id:"private",label:"Foreign resource",href:"https://private.invalid"}]}})]);
 const brand="/api/admin/brand",sig="/api/profile/signature",res="/api/profile/resources",media="/api/media";
 await expect(client(),brand,"GET",null,401);await expect(viewer.req,brand,"GET",null,401);
 const initial=await(await expect(owner.req,brand,"GET",null,200)).json();
 assert.equal(initial.id,local.id);assert.equal(initial.logo_url,null);assert.ok(!JSON.stringify(initial).includes("legacy.invalid"));
 await expect(owner.req,brand,"POST",{brandId:local.id,company_name:"No"},403);
 await expect(admin.req,brand,"POST",{brandId:remote.id,company_name:"No"},404);
 await expect(admin.req,brand,"POST",{brandId:local.id,team_id:b.id},400);
 await expect(admin.req,brand,"POST",{brandId:local.id,logo_url:"https://attacker.invalid/logo"},400);
 await expect(admin.req,brand,"POST",{brandId:local.id,company_name:"Updated"},403,{"sec-fetch-site":"cross-site"});
 const changed=await(await expect(admin.req,brand,"POST",{brandId:local.id,company_name:"Updated",core_values:["Integrity"],primary_brand_color:"#123456"},200)).json();
 assert.equal(changed.company_name,"Updated");assert.equal(changed.team_id,a.id);assert.equal((await db.teamBrandIdentity.findUnique({where:{id:remote.id}})).company_name,"Foreign brand secret");
 await expect(admin.req,brand+"?id="+remote.id,"DELETE",null,404);await expect(admin.req,brand+"?id="+local.id,"DELETE",null,409);
 for(const path of [sig,res]){await expect(owner.req,path+"?brandId="+remote.id,"GET",null,404);await expect(owner.req,path+"?brandId="+local.id,"POST",{},403);}
 await expect(admin.req,sig+"?brandId="+remote.id,"POST",{signatureHtml:"foreign"},404);
 await expect(admin.req,res+"?brandId="+remote.id,"POST",{resourceLinks:[]},404);
 const html='<b>Safe signature</b><img src="https://attacker.invalid" onerror="alert(1)"><a href="javascript:alert(1)">link</a>';
 await expect(admin.req,sig+"?brandId="+local.id,"POST",{signatureHtml:html,meta:{firstName:"Local",profileImage:"https://attacker.invalid",unknown:"secret"}},200);
 const saved=await(await expect(owner.req,sig+"?brandId="+local.id,"GET",null,200)).json();
 assert.match(saved.signature_html,/Safe signature/);assert.ok(!/img|javascript:|attacker.invalid|onerror/.test(saved.signature_html));assert.deepEqual(saved.signature_meta,{firstName:"Local"});
 await expect(owner.req,sig,"POST",{signatureHtml:"Personal"},200);assert.match((await(await expect(owner.req,sig,"GET",null,200)).json()).signature_html,/Personal/);
 assert.ok(!(await(await expect(peer.req,sig,"GET",null,200)).json()).signature_html.includes("Personal"));
 const resourceLinks=[{id:"valid",label:"Website",href:"https://example.invalid",iconUrl:"https://attacker.invalid/icon"},{id:"bad",label:"Bad",href:"javascript:alert(1)"}];
 const links=await(await expect(admin.req,res+"?brandId="+local.id,"POST",{resourceLinks},200)).json();
 assert.equal(links.resources.length,1);assert.equal(links.resources[0].href,"https://example.invalid/");assert.ok(!JSON.stringify(links).includes("attacker.invalid"));
 await expect(owner.req,res,"POST",{resourceLinks:[]},200);assert.deepEqual((await(await expect(owner.req,res,"GET",null,200)).json()).resources,[]);
 await expect(owner.req,sig+"/sync","POST",{signatureHtml:"No external sync"},409);await expect(admin.req,"/api/ai/scrape-brand","POST",{url:"http://127.0.0.1"},409);
 const actor=await resolveMailboxActor(owner.user.id);
 const asset=await storePrivateAsset(actor,await validatedFile(new File(["private media"],"asset.txt",{type:"text/plain"})),"DOCUMENT",async()=>{});
 const legacy=await db.mediaItem.create({data:{url:"https://legacy.invalid/private",filename:"Legacy media secret",mimeType:"text/plain",size:1,userId:owner.user.id,isPublic:true}});
 await expect(owner.req,media,"POST",{url:"https://attacker.invalid/file",filename:"bad"},400);
 await expect(peer.req,media,"POST",{url:asset.url},404);await expect(admin.req,media,"POST",{url:asset.url},404);await expect(foreign.req,media,"POST",{url:asset.url},404);
 await expect(owner.req,media,"POST",{url:asset.url,isPublic:true},409);
 const m=await(await expect(owner.req,media,"POST",{url:asset.url,filename:"spoof",size:999,title:"Local only"},200)).json();
 assert.equal(m.filename,"asset.txt");assert.equal(m.isPublic,false);assert.equal(m.size,13);
 assert.equal((await(await expect(owner.req,media,"POST",{url:asset.url},200)).json()).id,m.id);
 const list=await(await expect(owner.req,media,"GET",null,200)).json();
 assert.deepEqual(list.items.map(x=>x.id),[m.id]);assert.ok(!JSON.stringify(list).includes("Legacy media secret"));
 assert.deepEqual((await(await expect(peer.req,media,"GET",null,200)).json()).items,[]);
 assert.deepEqual((await(await expect(foreign.req,media,"GET",null,200)).json()).items,[]);
 await expect(peer.req,media,"PUT",{id:m.id,title:"No"},404);await expect(owner.req,media,"PUT",{id:legacy.id,title:"No"},404);
 await expect(owner.req,media,"PUT",{id:m.id,isPublic:true},409);await expect(owner.req,media,"PUT",{id:m.id,title:"Updated"},200);
 await expect(owner.req,media+"?id="+m.id,"DELETE",null,409);
 await db.documents.update({where:{id:asset.document.id},data:{key:"revoked"}});
 assert.deepEqual((await(await expect(owner.req,media,"GET",null,200)).json()).items,[]);
 await db.users.update({where:{id:owner.user.id},data:{session_version:{increment:1}}});await expect(owner.req,brand,"GET",null,401);await expect(owner.req,sig,"GET",null,401);
 console.log("Brand/profile/media scoped reads and writes, no parent/global fallback, field filtering, unsafe HTML/URLs/assets removed, private media ownership and revocation, external sync/research and destructive deletion denied.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
