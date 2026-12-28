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
const {issuePasswordReset,consumePasswordReset,securityRate}=require('../../lib/password-reset.ts');
const {comparePassword}=require('../../lib/password-utils.ts');
const {securityMailConfig}=require('../../lib/security-mail.ts');
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:"Reset A",slug:"reset-a-"+suffix()}}),b=await db.team.create({data:{name:"Reset B",slug:"reset-b-"+suffix()}});
 const [member,admin,peer,foreign]=await Promise.all([fixture(a.id),fixture(a.id,"ADMIN"),fixture(a.id),fixture(b.id,"ADMIN")]);
 const issue="/api/user/passwordReset",redeem="/api/user/resetPasswordWithToken",verify="/api/user/verify-email";
 const anon=client();
 for(const path of ["/api/auth/thirdweb/retired","/api/billing/surge/checkout","/api/surge-portal/retired","/api/v1/agent/purchase/retired","/api/webhooks/surge"]){await expect(anon,path,"GET",null,410);await expect(anon,path,"POST",{},410);}
 const original=await db.users.findUnique({where:{id:member.user.id}});
 const res1=await(await expect(anon,issue,"POST",{email:member.user.email},200)).json();
 const res2=await(await expect(anon,issue,"POST",{email:email()},200)).json();
 assert.deepEqual(res1,res2);assert.equal(await db.uocPasswordReset.count({where:{userId:member.user.id}}),0);
 await expect(anon,issue,"POST",{email:member.user.email},403,{"sec-fetch-site":"cross-site"});
 await expect(anon,redeem,"POST",{token:"legacy:"+member.user.id,newPassword:"new-password"},400);
 const cfg=securityMailConfig(JSON.stringify({region:"us-east-1",accessKeyId:"synthetic-id",secretAccessKey:"synthetic-secret",from:"security@example.invalid"}));assert.ok(cfg);
 const deliveries=[];const send=async(c,to,link)=>{assert.equal(c.from,"security@example.invalid");deliveries.push({to,link});return "mock-accepted-"+suffix();};
 assert.equal(await issuePasswordReset(member.user.email.toUpperCase(),send,cfg),true);
 assert.equal(await issuePasswordReset(member.user.email,send,cfg),false);
 assert.equal(deliveries.length,1);assert.equal(deliveries[0].to,member.user.email);
 const raw=deliveries[0].link.split("/").pop();assert.match(raw,/^[A-Za-z0-9_-]{43}$/);
 const record=await db.uocPasswordReset.findUnique({where:{userId:member.user.id}});
 assert.equal(record.tokenHash,createHash("sha256").update(raw).digest("hex"));assert.equal(record.state,"READY");assert.ok(!JSON.stringify(record).includes(raw));
 assert.equal((await db.users.findUnique({where:{id:member.user.id}})).session_version,original.session_version);
 assert.equal((await(await member.req("/api/auth/session")).json()).user?.id,member.user.id);
 const page=await anon("/reset-password/"+raw);assert.equal(page.status,200);assert.equal(page.headers.get("referrer-policy"),"no-referrer");assert.match(page.headers.get("cache-control")||"",/no-store/);
 await expect(anon,redeem,"POST",{token:raw,newPassword:"short"},400);
 await expect(anon,redeem,"POST",{token:raw,newPassword:"changed-password"},403,{"sec-fetch-site":"cross-site"});
 const password="new-"+suffix()+suffix()+suffix()+suffix();
 const attempts=await Promise.all([anon(redeem,payload("POST",{token:raw,newPassword:password})),anon(redeem,payload("POST",{token:raw,newPassword:"competing-password"}))]);
 assert.deepEqual(attempts.map(r=>r.status).sort(),[200,400]);
 const changed=await db.users.findUnique({where:{id:member.user.id}});
 assert.equal(changed.session_version,original.session_version+1);assert.ok(await comparePassword(password,changed.password)||await comparePassword("competing-password",changed.password));
 assert.equal((await db.uocPasswordReset.findUnique({where:{userId:member.user.id}})).state,"USED");
 await expect(anon,redeem,"POST",{token:raw,newPassword:"replay-password"},400);
 assert.notEqual((await(await member.req("/api/auth/session")).json()).user?.id,member.user.id);
 const oldAdmin=await db.users.findUnique({where:{id:admin.user.id}});
 assert.equal(await issuePasswordReset(admin.user.email,send,cfg),true);
 const adminRaw=deliveries.at(-1).link.split("/").pop();
 assert.equal(await consumePasswordReset(adminRaw,"admin-reset-"+suffix()),true);
 const newAdmin=await db.users.findUnique({where:{id:admin.user.id}});
 assert.equal(newAdmin.mfaEnabled,oldAdmin.mfaEnabled);assert.equal(newAdmin.mfaSecret,oldAdmin.mfaSecret);assert.equal(newAdmin.team_role,oldAdmin.team_role);
 assert.equal(await issuePasswordReset(peer.user.email,send,cfg),true);
 const peerRaw=deliveries.at(-1).link.split("/").pop();
 await db.users.update({where:{id:peer.user.id},data:{session_version:{increment:1}}});
 assert.equal(await consumePasswordReset(peerRaw,"cannot-use-old-version"),false);
 const broken=await db.users.create({data:{email:email(),team_id:a.id,team_role:"MEMBER",userStatus:"ACTIVE",password:original.password}});
 let unknown;assert.equal(await issuePasswordReset(broken.email,async(c,to,link)=>{unknown=link.split("/").pop();throw new Error("unknown receipt");},cfg),false);
 assert.equal((await db.uocPasswordReset.findUnique({where:{userId:broken.id}})).state,"REVIEW_REQUIRED");assert.equal(await consumePasswordReset(unknown,"cannot-use-unknown"),false);
 const expired=await db.users.create({data:{email:email(),team_id:a.id,team_role:"MEMBER",userStatus:"ACTIVE",password:original.password}});
 assert.equal(await issuePasswordReset(expired.email,send,cfg),true);
 await db.uocPasswordReset.update({where:{userId:expired.id},data:{expiresAt:new Date(0)}});
 assert.equal(await consumePasswordReset(deliveries.at(-1).link.split("/").pop(),"cannot-use-expired"),false);
 const rateSubject=suffix();assert.equal(await securityRate("synthetic",rateSubject,2),true);assert.equal(await securityRate("synthetic",rateSubject,2),true);assert.equal(await securityRate("synthetic",rateSubject,2),false);
 await expect(anon,verify,"GET",null,401);
 const status=await(await expect(foreign.req,verify,"GET",null,200)).json();assert.equal(status.verified,false);assert.equal(status.status,"PROVIDER_NOT_CONFIGURED");
 await expect(foreign.req,verify,"POST",{},409);await expect(foreign.req,verify,"PUT",{},403);
 assert.equal((await db.users.findUnique({where:{id:foreign.user.id}})).sesEmailVerified,false);
 await expect(foreign.req,verify,"POST",{},403,{"sec-fetch-site":"cross-site"});
 await expect(foreign.req,"/api/user/"+member.user.id+"/role","PATCH",{team_role:"VIEWER"},403,{"sec-fetch-site":"cross-site"});
 console.log("Password reset: generic public request, dedicated mail mock, digest/receipt, no pre-proof revocation, concurrent consume, expiry/version/MFA preservation, rate limit, origin and identity bypass denial.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
