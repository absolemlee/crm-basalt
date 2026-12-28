const {PrismaClient}=require('@prisma/client');
const {randomBytes,createHash}=require('node:crypto');
const bcrypt=require('bcryptjs');
const otp=require('otplib');
const assert=require('node:assert/strict');
const db=new PrismaClient(),base='http://127.0.0.1:3000',origin=new URL(process.env.NEXTAUTH_URL).origin;
const random=()=>randomBytes(32).toString('base64url');
const hash=s=>createHash('sha256').update(s).digest('hex');
const digest=s=>hash('uoc-mfa-recovery-v1:'+s.toUpperCase().replace(/-/g,''));
const opts={createCrypto:()=>new otp.NobleCryptoPlugin(),createBase32:()=>new otp.ScureBase32Plugin()};
const secret=()=>otp.generateSecret({...opts,length:20});
const code=(s,shift=0)=>otp.generate({...opts,secret:s,epoch:Math.floor(Date.now()/1000)+shift});
async function stable(){const left=30-(Math.floor(Date.now()/1000)%30);if(left<6)await new Promise(r=>setTimeout(r,(left+1)*1000))}
const json=(body,from=origin)=>({method:'POST',headers:{'content-type':'application/json',origin:from},body:JSON.stringify(body)});
function client(token){
 const jar=new Map(token?[['uoc-oauth-step',token]]:[]);
 return async(path,options={})=>{
  const headers=new Headers(options.headers);
  if(jar.size)headers.set('cookie',[...jar].map(([k,v])=>k+'='+v).join('; '));
  const r=await fetch(base+path,{...options,headers,redirect:'manual',signal:AbortSignal.timeout(120000)});
  for(const c of r.headers.getSetCookie()){const pair=c.split(';')[0],i=pair.indexOf('=');if(pair.slice(i+1))jar.set(pair.slice(0,i),pair.slice(i+1));else jar.delete(pair.slice(0,i));}
  return r;
 };
}
async function login(req,user,password,mfaCode='',recoveryCode='',provider='credentials'){
 const csrf=await(await req('/api/auth/csrf')).json();
 await req('/api/auth/callback/'+provider,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrfToken:csrf.csrfToken,email:user.email,password,mfaCode,recoveryCode,callbackUrl:base+'/dashboard',json:'true'})});
 return (await(await req('/api/auth/session')).json()).user?.id;
}
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const path='/api/user/mfa/recovery',password='Synthetic-'+random(),s=secret();
 const team=await db.team.create({data:{name:'Synthetic Recovery',slug:'recovery-'+random(),subscription_plan:'STARTER'}});
 async function user(role='MEMBER'){return db.users.create({data:{email:randomBytes(16).toString('hex')+'@example.invalid',password:await bcrypt.hash(hash(password),12),userStatus:'ACTIVE',team_id:team.id,team_role:role,mfaEnabled:true,mfaSecret:s,mfaMethod:'TOTP'}})}
 const u=await user('ADMIN'),other=await user(),browser=client();
 // Credential login canonicalizes email; fixtures must match the application's storage contract.
 assert.equal(u.email,u.email.toLowerCase());assert.equal(other.email,other.email.toLowerCase());
 await stable();
 assert.equal(await login(browser,u,password,await code(s,-30)),u.id);
 assert.equal((await client()(path)).status,401);
 assert.equal((await browser(path,json({action:'generate',currentPassword:password},'https://foreign.example'))).status,403);
 assert.equal((await browser(path,json({action:'generate',currentPassword:password,useRecoveryGrant:true}))).status,403);
 const generated=await browser(path,json({action:'generate',currentPassword:password,existingCode:await code(s)}));
 assert.equal(generated.status,200,await generated.clone().text());assert.equal(generated.headers.get('cache-control'),'no-store');
 const codes=(await generated.json()).codes;
 assert.equal(codes.length,10);assert.equal(new Set(codes).size,10);assert.ok(codes.every(c=>/^[A-F0-9]{8}(-[A-F0-9]{8}){3}$/.test(c)));
 const stored=await db.mfaRecoveryCode.findMany({where:{userId:u.id}});assert.equal(stored.length,10);assert.ok(stored.every(x=>codes.some(c=>digest(c)===x.digest)&&!JSON.stringify(x).includes(codes[0])));
 assert.equal((await(await browser('/api/auth/session')).json()).user,undefined);
 assert.equal(await login(client(),other,password,'',codes[0]),undefined);
 assert.equal(await login(client(),u,'wrong-password','',codes[0]),undefined);
 assert.equal(await db.mfaRecoveryCode.count({where:{userId:u.id}}),10);
 const a=client(),b=client();const outcomes=await Promise.all([login(a,u,password,'',codes[0]),login(b,u,password,'',codes[0])]);
 assert.equal(outcomes.filter(x=>x===u.id).length,1);
 const recovered=outcomes[0]===u.id?a:b;
 assert.equal(await login(client(),u,password,'',codes[0]),undefined);
 assert.equal((await(await recovered(path)).json()).remaining,9);
 assert.equal((await(await recovered('/api/user/mfa/status')).json()).recoveryEnrollmentAvailable,true);
 assert.equal((await recovered(path,json({action:'generate',currentPassword:password,useRecoveryGrant:true}))).status,403);
 assert.equal((await recovered('/api/user/mfa/disable',json({method:'all',currentPassword:password,useRecoveryGrant:true}))).status,403);
 // Grant is scoped to enrollment, one use, requires password, enrollment clears old codes.
 assert.equal((await recovered('/api/user/mfa/setup',json({currentPassword:'wrong',useRecoveryGrant:true}))).status,403);
 const enrollment=await recovered('/api/user/mfa/setup',json({currentPassword:password,useRecoveryGrant:true}));
 assert.equal(enrollment.status,200,await enrollment.clone().text());
 await db.mfaChallenge.deleteMany({where:{key:u.id+':management-attempts'}});
 assert.equal((await recovered('/api/user/mfa/setup',json({currentPassword:password,useRecoveryGrant:true}))).status,403);
 const newSecret=(await enrollment.json()).secret;
 await db.mfaChallenge.deleteMany({where:{key:{in:[u.id+':totp-attempts',u.id+':management-attempts']}}});
 const finished=await recovered('/api/user/mfa/verify',json({secret:newSecret,code:await code(newSecret)}));
 assert.equal(finished.status,200,await finished.clone().text());
 assert.equal(await db.mfaRecoveryCode.count({where:{userId:u.id}}),0);
 assert.equal(await db.mfaRecoveryGrant.count({where:{userId:u.id}}),0);
 assert.equal((await(await recovered('/api/auth/session')).json()).user,undefined);
 assert.equal(await login(client(),u,password,'',codes[1]),undefined);
 // OAuth recovery uses the same one-use code and atomically consumes provider intent.
 const externalCode=randomBytes(16).toString('hex').toUpperCase();
 await db.mfaRecoveryCode.create({data:{userId:other.id,digest:digest(externalCode)}});
 await db.systemAuthConfig.upsert({where:{provider:'facebook'},create:{provider:'facebook',clientId:'recovery-app',clientSecret:'fixture-only',enabled:true},update:{clientId:'recovery-app',clientSecret:'fixture-only',enabled:true}});
 const ns=hash(JSON.stringify(['facebook','recovery-app'])),identityKey=hash(JSON.stringify([ns,'facebook',other.id]));
 await db.oAuthIdentity.create({data:{userId:other.id,provider:'facebook',identityKey}});
 const token=random();await db.oAuthStepIntent.create({data:{tokenHash:hash(token),userId:other.id,identityKey,provider:'facebook',namespace:ns,sessionVersion:other.session_version,expiresAt:new Date(Date.now()+300000)}});
 assert.equal(await login(client(),other,'','',externalCode,'oauth-stepup'),undefined);
 const oa=client(token),ob=client(token);
 const oo=await Promise.all([login(oa,other,'','',externalCode,'oauth-stepup'),login(ob,other,'','',externalCode,'oauth-stepup')]);
 assert.equal(oo.filter(x=>x===other.id).length,1);
 assert.equal(await db.oAuthStepIntent.count({where:{userId:other.id}}),0);
 assert.equal(await db.mfaRecoveryCode.count({where:{userId:other.id}}),0);
 assert.equal(await login(client(token),other,'','',externalCode,'oauth-stepup'),undefined);
 const oldGrant=await db.mfaRecoveryGrant.findUnique({where:{userId:other.id}});
 assert.equal(oldGrant.sessionVersion,other.session_version+1);
 await db.mfaRecoveryGrant.update({where:{userId:other.id},data:{expiresAt:new Date(Date.now()-1000)}});
 assert.equal((await (oo[0]===other.id?oa:ob)('/api/user/mfa/setup',json({currentPassword:password,useRecoveryGrant:true}))).status,403);
 // Rotation and explicit revocation using an actual current authenticator factor.
 const recoveredOther=oo[0]===other.id?oa:ob;
 const first=await recoveredOther(path,json({action:'generate',currentPassword:password,existingCode:await code(s)}));
 assert.equal(first.status,200,await first.clone().text());const oldSet=(await first.json()).codes;
 const r1=client();assert.equal(await login(r1,other,password,'',oldSet[0]),other.id);
 // Advance the disposable fixture's last-step marker to simulate a fresh time window;
 // real replay and parallel consumption are separately asserted above and in prior gates.
 await db.users.update({where:{id:other.id},data:{mfaTotpLastStep:null}});
 const second=await r1(path,json({action:'generate',currentPassword:password,existingCode:await code(s)}));
 assert.equal(second.status,200,await second.clone().text());const newSet=(await second.json()).codes;
 assert.equal(await db.mfaRecoveryCode.count({where:{userId:other.id,digest:{in:oldSet.map(digest)}}}),0);
 const r2=client();assert.equal(await login(r2,other,password,'',newSet[0]),other.id);
 await db.users.update({where:{id:other.id},data:{mfaTotpLastStep:null}});
 const revoked=await r2(path,json({action:'revoke',currentPassword:password,existingCode:await code(s)}));
 assert.equal(revoked.status,200,await revoked.clone().text());
 assert.equal(await db.mfaRecoveryCode.count({where:{userId:other.id}}),0);
 assert.equal(await db.mfaRecoveryGrant.count({where:{userId:other.id}}),0);
 console.log('Recovery codes HTTP: 128-bit one-time issuance/hash/redaction, origin and reauthentication, cross-user/password denial, atomic replay, revocation, scoped one-use replacement grant, old code clearing and OAuth recovery passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
