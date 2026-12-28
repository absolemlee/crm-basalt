const {enrolled,mfaCode}=require('./privileged-fixture.cjs');
const {PrismaClient}=require('@prisma/client');
const bcrypt=require('bcryptjs');
const {randomBytes,createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const db=new PrismaClient();
const base='http://127.0.0.1:3000';
const suffix=()=>randomBytes(8).toString('hex');
const json=(method,body,headers={})=>({method,headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
const keyHeader=(raw)=>({authorization:'Bearer '+raw});
function client(){
 const cookies=new Map();
 return async function req(path,opts={}){
  const headers=new Headers(opts.headers);
  if(cookies.size)headers.set('cookie',[...cookies].map(([k,v])=>k+'='+v).join('; '));
  const result=await fetch(base+path,{...opts,headers,redirect:'manual',signal:AbortSignal.timeout(120000)});
  for(const c of result.headers.getSetCookie()){const pair=c.split(';')[0];const i=pair.indexOf('=');const key=pair.slice(0,i);const value=pair.slice(i+1);if(value)cookies.set(key,value);else cookies.delete(key);}
  return result;
 };
}
async function fixture(team,role,legacyAdmin=false){
 const password=suffix()+suffix();
 const user=await db.users.create({data:{email:'uoc-key-'+suffix()+'@example.invalid',name:'Synthetic '+role,password:await bcrypt.hash(createHash('sha256').update(password).digest('hex'),12),userStatus:'ACTIVE',team_id:team.id,team_role:role,termsAccepted:true,...enrolled(role,legacyAdmin)}});
 const req=client();
 const csrf=await(await req('/api/auth/csrf')).json();
 const login=await req('/api/auth/callback/credentials',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrfToken:csrf.csrfToken,email:user.email,password,mfaCode:await mfaCode(user),callbackUrl:base+'/sign-in',json:'true'})});
 assert.ok(login.status<400);
 assert.equal((await(await req('/api/auth/session')).json()).user?.id,user.id);
 return{user,req,password};
}
const {resolveMailboxActor}=require('../../lib/mailbox-sync.ts');
const {issueMailboxConnection,claimMailboxConnection,finishMailboxConnection,pkceChallenge,connectionCookie,mailboxRedirect}=require('../../lib/mailbox-connection.ts');
const {resolveGoogleConfig}=require('../../lib/gmail.ts');
const {resolveMicrosoftConfig}=require('../../lib/microsoft.ts');
const {decryptSecret}=require('../../lib/encryption.ts');
const {prismadb}=require('../../lib/prisma.ts');
const hash=s=>createHash('sha256').update(s).digest('hex');
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 assert.match(process.env.ENCRYPTION_MASTER_KEY||'',/^[a-f0-9]{64}$/i);
 for(const provider of ['google','microsoft'])await db.systemAuthConfig.upsert({where:{provider},create:{provider,clientId:'synthetic-mailbox-'+provider,clientSecret:'synthetic-not-real',enabled:true,tenantId:'common'},update:{clientId:'synthetic-mailbox-'+provider,clientSecret:'synthetic-not-real',enabled:true,tenantId:'common'}});
 const a=await db.team.create({data:{name:'Mailbox link A',slug:'mail-link-a-'+suffix()}});
 const b=await db.team.create({data:{name:'Mailbox link B',slug:'mail-link-b-'+suffix()}});
 const [owner,foreign,viewer]=await Promise.all([fixture(a,'MEMBER'),fixture(b,'MEMBER'),fixture(a,'VIEWER')]);
 const actor=await resolveMailboxActor(owner.user.id), other=await resolveMailboxActor(foreign.user.id);assert.ok(actor&&other);
 const gc=await resolveGoogleConfig(), mc=await resolveMicrosoftConfig();
 const anon=client(), cb=(path,state)=>path+'?'+new URLSearchParams({code:'synthetic-no-provider-call',state});
 for(const path of ['/api/google/auth-url','/api/gmail/connect','/api/microsoft/auth','/api/google/status','/api/gmail/status']){
  assert.equal((await anon(path)).status,401);
  assert.equal((await viewer.req(path)).status,401);
 }
 assert.equal((await anon('/api/google/status',{headers:{'x-wallet':'synthetic'}})).status,401);
 assert.equal((await owner.req('/api/google/auth-url',{headers:{'sec-fetch-site':'cross-site'}})).status,403);
 let res=await owner.req('/api/google/auth-url');assert.equal(res.status,200,await res.clone().text());
 assert.match(res.headers.get('cache-control'),/no-store/i);
 let u=new URL((await res.json()).url);assert.equal(u.hostname,'accounts.google.com');assert.equal(u.searchParams.get('redirect_uri'),gc.redirectUri);
 assert.equal(u.searchParams.get('code_challenge_method'),'S256');
 let state=u.searchParams.get('state');assert.match(state,/^[A-Za-z0-9_-]{43}$/);
 const cookieName=connectionCookie('google').name;
 let c=res.headers.getSetCookie().find(s=>s.startsWith(cookieName+'='));assert.match(c,/HttpOnly/i);assert.match(c,/SameSite=Lax/i);
 let verifier=c.split(';')[0].split('=')[1];assert.equal(u.searchParams.get('code_challenge'),pkceChallenge(verifier));
 let stored=await db.mailboxConnectionIntent.findUnique({where:{userId_provider:{userId:actor.userId,provider:'google'}}});
 assert.equal(stored.stateHash,hash(state));assert.equal(stored.verifierHash,hash(verifier));assert.notEqual(stored.stateHash,state);
 assert.equal((await foreign.req(cb('/api/google/callback',state))).status,403);
 assert.equal((await owner.req(cb('/api/gmail/callback',state))).status,403); // wrong registered alias
 assert.equal((await owner.req(cb('/api/microsoft/callback',state))).status,403);
 assert.equal((await owner.req(cb('/api/google/callback',Buffer.from(JSON.stringify({u:foreign.user.id})).toString('base64url')))).status,403);
 assert.equal((await owner.req('/api/google/callback?code=synthetic')).status,400);
 assert.equal((await anon(cb('/api/google/callback',state))).status,401);
 assert.equal(await claimMailboxConnection(other,'google',gc,state,verifier,'/api/google/callback'),null);
 assert.equal(await claimMailboxConnection(actor,'google',gc,state,randomBytes(32).toString('base64url'),'/api/google/callback'),null);
 assert.equal(await claimMailboxConnection(actor,'google',{...gc,clientId:'other'},state,verifier,'/api/google/callback'),null);
 assert.equal(await db.gmail_Tokens.count({where:{user:{in:[actor.userId,other.userId]}}}),0);
 // Exercise the same server-side claim and transactional persistence directly; no real token endpoint.
 const claims=await Promise.all([claimMailboxConnection(actor,'google',gc,state,verifier,'/api/google/callback'),claimMailboxConnection(actor,'google',gc,state,verifier,'/api/google/callback')]);
 assert.equal(claims.filter(Boolean).length,1);const claim=claims.find(Boolean);
 await assert.rejects(()=>finishMailboxConnection(claim,gc,{accessToken:'synthetic-access',refreshToken:''}),/consent/);
 await finishMailboxConnection(claim,gc,{accessToken:'synthetic-access',refreshToken:'synthetic-refresh',scope:'synthetic'});
 const token=await db.gmail_Tokens.findFirst({where:{user:actor.userId,provider:'google'}});
 assert.match(token.access_token,/^aes256gcm:/);assert.equal(decryptSecret(token.access_token),'synthetic-access');assert.equal(decryptSecret(token.refresh_token),'synthetic-refresh');
 await assert.rejects(()=>finishMailboxConnection(claim,gc,{accessToken:'invalid-replay',refreshToken:'invalid-replay'}),/intent invalid/);
 assert.equal((await owner.req(cb('/api/google/callback',state))).status,403);
 const status=await owner.req('/api/google/status');assert.equal(status.status,200);const statusBody=await status.json();assert.equal(statusBody.connected,true);assert.equal(statusBody.access_token,undefined);assert.equal(statusBody.refresh_token,undefined);
 assert.equal((await(await foreign.req('/api/google/status')).json()).connected,false);
 // A subsequent intent replaces prior browser proof and prevents an in-flight old claim writing.
 const i1=await issueMailboxConnection(actor,'google',gc);
 const old=await claimMailboxConnection(actor,'google',gc,i1.state,i1.verifier,'/api/google/callback');assert.ok(old);
 const i2=await issueMailboxConnection(actor,'google',gc);
 assert.equal(await claimMailboxConnection(actor,'google',gc,i1.state,i1.verifier,'/api/google/callback'),null);
 await assert.rejects(()=>finishMailboxConnection(old,gc,{accessToken:'replaced',refreshToken:'replaced'}),/intent invalid/);
 await db.mailboxConnectionIntent.update({where:{userId_provider:{userId:actor.userId,provider:'google'}},data:{expiresAt:new Date(0)}});
 assert.equal(await claimMailboxConnection(actor,'google',gc,i2.state,i2.verifier,'/api/google/callback'),null);
 // Microsoft actual consent URL and synthetic exchange persistence.
 res=await owner.req('/api/microsoft/auth');assert.equal(res.status,302);
 u=new URL(res.headers.get('location'));assert.equal(u.hostname,'login.microsoftonline.com');assert.equal(u.searchParams.get('redirect_uri'),mc.redirectUri);assert.equal(u.searchParams.get('code_challenge_method'),'S256');
 c=res.headers.getSetCookie().find(s=>s.startsWith(connectionCookie('microsoft').name+'='));verifier=c.split(';')[0].split('=')[1];state=u.searchParams.get('state');
 assert.equal(u.searchParams.get('code_challenge'),pkceChallenge(verifier));
 const ms=await claimMailboxConnection(actor,'microsoft',mc,state,verifier,'/api/microsoft/callback');assert.ok(ms);
 await finishMailboxConnection(ms,mc,{accessToken:'ms-access',refreshToken:'ms-refresh'});assert.equal(decryptSecret((await db.microsoft_Tokens.findFirst({where:{user:actor.userId}})).refresh_token),'ms-refresh');
 const i3=await issueMailboxConnection(actor,'microsoft',mc);const stale=await claimMailboxConnection(actor,'microsoft',mc,i3.state,i3.verifier,'/api/microsoft/callback');assert.ok(stale);
 await db.users.update({where:{id:actor.userId},data:{session_version:{increment:1}}});
 await assert.rejects(()=>finishMailboxConnection(stale,mc,{accessToken:'stale',refreshToken:'stale'}),/actor changed/);
 assert.equal(await db.systemActivity.count({where:{userId:actor.userId,action:'MAILBOX_CONNECTED'}}),2);
 console.log('Mailbox OAuth: actual consent URLs, PKCE, hashed browser intent, anonymous/wallet/foreign/provider/path/legacy/expired/replay denials, transactional encrypted token persistence and revocation passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
