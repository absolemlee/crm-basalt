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
 const a=await db.team.create({data:{id:"333333333333333333333333",name:"Delegated A",slug:"delegated-a-"+suffix(),subscription_plan:"STARTER"}}),b=await db.team.create({data:{name:"Delegated B",slug:"delegated-b-"+suffix(),subscription_plan:"STARTER"}});
 const [member,peer,foreign]=await Promise.all([fixture(a.id),fixture(a.id),fixture(b.id)]);
 const [own,other,remote]=await Promise.all([db.crm_Leads.create({data:{lastName:"Own lead",team_id:a.id,assigned_to:member.user.id, email:email(),outreach_open_token:"private-secret"} }),db.crm_Leads.create({data:{lastName:"Peer lead",team_id:a.id,assigned_to:peer.user.id}}),db.crm_Leads.create({data:{lastName:"Foreign lead",team_id:b.id,assigned_to:foreign.user.id}})]);
 const fa=await db.crm_Accounts.create({data:{v:0,name:"Foreign account",team_id:b.id}});
 const corrupt=await db.crm_Leads.create({data:{lastName:"Corrupt",team_id:a.id,assigned_to:member.user.id,accountsIDs:fa.id}});
 const codeVerifier=randomBytes(32).toString("base64url"),challenge=createHash("sha256").update(codeVerifier).digest("base64url"),state=randomBytes(32).toString("base64url"),redirectUri="https://client.example.invalid/callback";
 const q={response_type:"code",client_id:"synthetic-client",redirect_uri:redirectUri,scope:"leads:read",state,code_challenge:challenge,code_challenge_method:"S256"};
 const path=(over={})=>"/api/oauth/authorize?"+new URLSearchParams({...q,...over});
 const anon=client(),origin={origin:base};
 await expect(anon,path(),"GET",null,401);await expect(foreign.req,path(),"GET",null,403);
 await expect(member.req,path({redirect_uri:"https://attacker.example.invalid/callback"}),"GET",null,400);
 await expect(member.req,path({scope:"outreach:write leads:read"}),"GET",null,409);
 await expect(member.req,path({json:"1"}),"GET",null,400);
 const initial=await expect(member.req,path(),"GET",null,302),location=new URL(initial.headers.get("location"));assert.equal(location.origin,base);
 const intent=location.searchParams.get("intent"),consent="/api/oauth/generate-code";
 assert.ok(intent);assert.equal((await db.uocDelegatedIntent.findFirst({where:{userId:member.user.id}})).intentHash,createHash("sha256").update(intent).digest("hex"));
 await expect(peer.req,consent+"?intent="+intent,"GET",null,400);
 const shown=(await(await expect(member.req,consent+"?intent="+intent,"GET",null,200)).json());assert.equal(shown.scope,"leads:read");assert.equal(shown.client,"Synthetic read-only client");
 await expect(member.req,consent,"POST",{intent,approve:true},403,{origin:"https://attacker.example.invalid"});
 await expect(member.req,consent,"POST",{intent,approve:false},400,origin);
 const approval=await(await expect(member.req,consent,"POST",{intent,approve:true},200,origin)).json(),callback=new URL(approval.redirect);assert.equal(callback.origin,"https://client.example.invalid");assert.equal(callback.pathname,"/callback");assert.equal(callback.searchParams.get("state"),state);
 const code=callback.searchParams.get("code");assert.match(code,/^uoc_code_/);assert.ok(await db.oauth_Authorization_Codes.findUnique({where:{code:createHash("sha256").update(code).digest("hex")}}));assert.equal(await db.oauth_Authorization_Codes.findUnique({where:{code}}),null);
 await expect(member.req,consent,"POST",{intent,approve:true},400,origin);
 const body={grant_type:"authorization_code",code,client_id:"synthetic-client",redirect_uri:redirectUri,code_verifier:codeVerifier};
 const tokenPath="/api/oauth/token";
 await expect(anon,tokenPath,"POST",{...body,code_verifier:randomBytes(32).toString("base64url")},400);
 const systemCount=await db.systemServices.count({where:{name:"basaltecho"}});
 const parallel=await Promise.all([anon(tokenPath,payload("POST",body)),anon(tokenPath,payload("POST",body))]);
 assert.equal(parallel.filter(x=>x.status===200).length,1);assert.ok(parallel.every(x=>[200,400].includes(x.status)));
 const token=await parallel.find(x=>x.status===200).json();assert.match(token.access_token,/^uoc_access_/);assert.equal(token.refresh_token,undefined);assert.equal(token.expires_in,900);
 assert.equal(await db.systemServices.count({where:{name:"basaltecho"}}),systemCount);
 assert.ok(await db.uocDelegatedAccess.findUnique({where:{tokenHash:createHash("sha256").update(token.access_token).digest("hex")}}));
 const auth={authorization:"Bearer "+token.access_token},leadPath="/api/oauth/leads",r=await expect(anon,leadPath,"GET",null,200,auth);
 const result=await r.json();assert.deepEqual(result.data.map(l=>l.id),[own.id]);assert.ok(!JSON.stringify(result).includes("private-secret"));assert.ok(!JSON.stringify(result).includes(own.email));
 assert.equal(r.headers.get("cache-control"),"no-store");await expect(member.req,leadPath,"GET",null,401,auth);
 await expect(anon,"/api/v1/leads","GET",null,401,auth);await expect(anon,leadPath,"GET",null,401,{authorization:"Bearer access_"+member.user.id+"_forged"});
 await expect(peer.req,"/api/oauth/revoke","POST",{client_id:"synthetic-client"},200,origin);await expect(anon,leadPath,"GET",null,200,auth);
 await expect(member.req,"/api/oauth/revoke","POST",{client_id:"synthetic-client"},200,origin);await expect(anon,leadPath,"GET",null,401,auth);
 const started=await expect(member.req,path(),"GET",null,302),intent2=new URL(started.headers.get("location")).searchParams.get("intent");
 const approved2=await(await expect(member.req,consent,"POST",{intent:intent2,approve:true},200,origin)).json();
 const code2=new URL(approved2.redirect).searchParams.get("code"),second=await(await expect(anon,tokenPath,"POST",{...body,code:code2},200)).json();
 const auth2={authorization:"Bearer "+second.access_token};await expect(anon,leadPath,"GET",null,200,auth2);
 await db.users.update({where:{id:member.user.id},data:{session_version:{increment:1}}});
 await expect(anon,leadPath,"GET",null,401,auth2);
 for(const [p,m] of [["/api/basaltecho/control","POST"],["/api/basaltecho/credits","GET"],["/api/basaltecho/credits","POST"]])await expect(peer.req,p,m,{},409);
 console.log("Delegated OAuth registered client, explicit consent, exact redirect, PKCE, one-use code, opaque scoped token, tenant/owner read, revocation, no global wallet writes passed.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
