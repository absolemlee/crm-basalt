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
const {extractDomainFromEmail,researchCompany}=require('../../lib/outreach/company-research.ts');
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:'Preview A',slug:'preview-a-'+suffix()}}),b=await db.team.create({data:{name:'Preview B',slug:'preview-b-'+suffix()}});
 const [member,peer,admin,foreign,viewer]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id,'ADMIN'),fixture(b.id,'ADMIN'),fixture(a.id,'VIEWER')]);
 const localBrand=await db.teamBrandIdentity.create({data:{team_id:a.id,company_name:'Local preview brand',primary_brand_color:'#324859'}});
 const otherBrand=await db.teamBrandIdentity.create({data:{team_id:b.id,company_name:'Foreign confidential brand'}});
 const project=await db.boards.create({data:{v:1,title:'Local board',description:'Local briefing',team_id:a.id,user:member.user.id}});
 const peerBoard=await db.boards.create({data:{v:1,title:'Peer board',description:'Peer confidential briefing',team_id:a.id,user:peer.user.id}});
 const otherBoard=await db.boards.create({data:{v:1,title:'Foreign board',description:'Foreign confidential briefing',team_id:b.id,user:foreign.user.id}});
 const foreignAccount=await db.crm_Accounts.create({data:{v:1,name:'Foreign account',team_id:b.id,assigned_to:foreign.user.id}});
 const mk=(u,extra={})=>db.crm_Leads.create({data:{firstName:'Synthetic',lastName:'Lead',email:'private@127.0.0.1',phone:'+15551234567',team_id:u.user.team_id,assigned_to:u.user.id,...extra}});
 const [mine,other,remote,badBoard,badAccount,peerProject,opted]=await Promise.all([
  mk(member,{project:project.id}),mk(peer),mk(foreign),mk(member,{project:otherBoard.id}),mk(member,{accountsIDs:foreignAccount.id}),mk(member,{project:peerBoard.id}),mk(member,{opt_out:true})]);
 const path=(channel,l)=>'/api/outreach/preview/'+channel+'/'+l.id;
 const request={includeResearch:true,promptOverride:'Use external research https://127.0.0.1/private',meetingLinkOverride:'https://127.0.0.1/private'};
 for(const ch of ['email','sms']){
  await expect(client(),path(ch,mine),'POST',request,401);
  await expect(viewer.req,path(ch,mine),'POST',request,401);
  await expect(peer.req,path(ch,mine),'POST',request,404);
  await expect(member.req,path(ch,other),'POST',request,404);
  await expect(foreign.req,path(ch,mine),'POST',request,404);
  await expect(admin.req,path(ch,remote),'POST',request,404);
  await expect(member.req,path(ch,badBoard),'POST',request,409);
  await expect(member.req,path(ch,badAccount),'POST',request,409);
  await expect(member.req,path(ch,peerProject),'POST',request,409);
  await expect(member.req,path(ch,opted),'POST',request,409);
  await expect(member.req,path(ch,mine),'POST',request,403,{'sec-fetch-site':'cross-site'});
  await expect(member.req,path(ch,mine),'POST',{...request,brandId:otherBrand.id},404);
  const res=await expect(member.req,path(ch,mine),'POST',{...request,brandId:localBrand.id},200);
  assert.match(res.headers.get('cache-control')||'',/no-store/);
  const data=await res.json();assert.equal(data.generation,'local-draft');assert.equal(data.researchStatus,'not-performed');assert.match(data.notice,/external research/);
  const serialized=JSON.stringify(data);assert.ok(!serialized.includes('127.0.0.1')&&!serialized.includes(mine.email)&&!serialized.includes(mine.phone)&&!serialized.includes('Foreign confidential')&&!serialized.includes('Peer confidential'));
  if(ch==='email'){assert.equal(data.project.title,'Local board');assert.equal(data.researchSummary,'');assert.match(data.html,/Local preview brand/);}
  else{assert.match(data.body,/Reply STOP to opt out/);assert.ok(data.body.length<=320);}
  await expect(admin.req,path(ch,other),'POST',{},200);
 }
 const template='/api/outreach/preview/template';
 await expect(client(),template,'POST',{},401);await expect(viewer.req,template,'POST',{},401);
 await expect(member.req,template,'POST',{brandId:otherBrand.id},404);
 await expect(member.req,template,'POST',{brandId:localBrand.id,templateId:'__proto__'},400);
 await expect(member.req,template,'POST',{brandId:localBrand.id},403,{'sec-fetch-site':'cross-site'});
 const req={templateId:'bold',brandId:localBrand.id,baseUrl:'https://private.invalid',props:{
  subjectPreview:'<script>evil</script>',bodyText:'<img src=x onerror=alert(1)>',signatureHtml:'<img src=https://private.invalid>',brand:{logoUrl:'https://private.invalid',accentColor:'red;url(https://private.invalid)'},resources:[{href:'https://private.invalid'}],templateOptions:{bannerImageUrl:'https://bucket.s3.example.invalid/foreign/key'}}};
 const tr=await expect(member.req,template,'POST',req,200);assert.match(tr.headers.get('cache-control')||'',/no-store/);
 const rendered=await tr.json();assert.equal(rendered.generation,'local-draft');assert.match(rendered.html,/&lt;script&gt;/);assert.match(rendered.html,/&lt;img src=x onerror=alert\(1\)&gt;/);
 for(const bad of ['<script','<img','https://private.invalid','foreign/key','url('])assert.ok(!rendered.html.includes(bad));
 const originalFetch=global.fetch;global.fetch=()=>{throw Error('Unexpected company research egress');};
 try{assert.equal(await researchCompany(mine.email),null);assert.equal(await researchCompany('lead@example.com'),null);assert.equal(extractDomainFromEmail('lead@127.0.0.1'),null);assert.equal(extractDomainFromEmail('lead@example.com'), 'example.com');}finally{global.fetch=originalFetch;}
 const unchanged=await db.crm_Leads.findUnique({where:{id:mine.id}});assert.equal(unchanged.outreach_first_message_id,null);assert.equal(unchanged.sms_sent_at,null);assert.equal(await db.crm_Outreach_Items.count({where:{lead:mine.id}}),0);
 await db.users.update({where:{id:member.user.id},data:{session_version:{increment:1}}});
 await expect(member.req,path('email',mine),'POST',{},401);await expect(member.req,template,'POST',{},401);
 console.log('Outreach preview: actual HTTP home-tenant/assignment/role/origin and revocation, corrupt account/project and brand denial, local-only draft, no egress or delivery, escaped inert template with no presigned or remote assets passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
