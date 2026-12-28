const { PrismaClient }=require('@prisma/client');
const { randomBytes, createHash }=require('node:crypto');
const bcrypt=require('bcryptjs');
const otp=require('otplib');
const assert=require('node:assert/strict');
const {encryptTotpSecret,decryptTotpSecret}=require('../../lib/totp-secret-store.ts');
const {credentialAttemptKey,CREDENTIAL_LIMIT}=require('../../lib/credential-throttle.ts');
const {comparePassword,hashPassword}=require('../../lib/password-utils.ts');
const db=new PrismaClient(),base='http://127.0.0.1:3000';
const suffix=()=>randomBytes(8).toString('hex');
const hash=s=>createHash('sha256').update(s).digest('hex');
const opts={createCrypto:()=>new otp.NobleCryptoPlugin(),createBase32:()=>new otp.ScureBase32Plugin()};
const secret=()=>otp.generateSecret({...opts,length:20});
const code=s=>otp.generate({...opts,secret:s});
const json=body=>({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
function client(){
 const jar=new Map();
 return async(path,options={})=>{
  const headers=new Headers(options.headers);
  if(jar.size)headers.set('cookie',[...jar].map(([k,v])=>k+'='+v).join('; '));
  const r=await fetch(base+path,{...options,headers,redirect:'manual',signal:AbortSignal.timeout(120000)});
  for(const c of r.headers.getSetCookie()){const pair=c.split(';')[0],i=pair.indexOf('=');if(pair.slice(i+1))jar.set(pair.slice(0,i),pair.slice(i+1));else jar.delete(pair.slice(0,i))}
  return r;
 };
}
async function login(user,password,mfaCode=''){
 const req=client(),csrf=await(await req('/api/auth/csrf')).json();
 const response=await req('/api/auth/callback/credentials',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrfToken:csrf.csrfToken,email:user.email,password,mfaCode,callbackUrl:base+'/dashboard',json:'true'})});
 const session=await(await req('/api/auth/session')).json();
 assert.equal(session.user?.mfaSecret,undefined);
 const result=await response.json();
 return {id:session.user?.id,error:result.url?new URL(result.url,base).searchParams.get('error'):null};
}
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const team=await db.team.create({data:{name:'Synthetic Crypto',slug:'enc-'+suffix(),subscription_plan:'STARTER'}});
 const password='Synthetic-'+suffix(),pw=await bcrypt.hash(hash(password),12),s=secret();
 const mk=(seed=null)=>db.users.create({data:{email:suffix()+'@example.invalid',name:'Synthetic crypto',password:pw,userStatus:'ACTIVE',team_id:team.id,team_role:'MEMBER',...(seed?{mfaEnabled:true,mfaMethod:'TOTP',mfaSecret:seed}:{})}});
 const legacy=await mk(s),other=await mk(s),rotated=await mk(s);
 const sample=encryptTotpSecret(legacy.id,s);
 assert.match(sample,/^uoc-totp-v1\.ci-current\./);assert.ok(!sample.includes(s));
 assert.notEqual(sample,encryptTotpSecret(legacy.id,s));
 assert.deepEqual(decryptTotpSecret(legacy.id,sample),{secret:s,needsRewrite:false});
 assert.equal(decryptTotpSecret(other.id,sample),null);
 const parts=sample.split('.');parts[3]=(parts[3][0]==='A'?'B':'A')+parts[3].slice(1);
 assert.equal(decryptTotpSecret(legacy.id,parts.join('.')),null);
 const savedKeys=process.env.UOC_TOTP_KEYS,savedActive=process.env.UOC_TOTP_ACTIVE_KEY;
 delete process.env.UOC_TOTP_KEYS;
 assert.equal(decryptTotpSecret(legacy.id,sample),null);assert.equal(decryptTotpSecret(legacy.id,s),null);
 assert.throws(()=>encryptTotpSecret(legacy.id,s));process.env.UOC_TOTP_KEYS=savedKeys;
 process.env.UOC_TOTP_ALLOW_LEGACY='false';assert.equal(decryptTotpSecret(legacy.id,s),null);process.env.UOC_TOTP_ALLOW_LEGACY='true';
 process.env.UOC_TOTP_ACTIVE_KEY='ci-old';const old=encryptTotpSecret(rotated.id,s);
 process.env.UOC_TOTP_ACTIVE_KEY=savedActive;assert.deepEqual(decryptTotpSecret(rotated.id,old),{secret:s,needsRewrite:true});
 await db.users.update({where:{id:rotated.id},data:{mfaSecret:old}});
 assert.equal((await login(legacy,password,'not-a-code')).id,undefined);
 assert.equal((await db.users.findUnique({where:{id:legacy.id}})).mfaSecret,s);
 assert.equal((await login(legacy,password,await code(s))).id,legacy.id);
 const migrated=(await db.users.findUnique({where:{id:legacy.id}})).mfaSecret;
 assert.match(migrated,/^uoc-totp-v1\.ci-current\./);assert.deepEqual(decryptTotpSecret(legacy.id,migrated),{secret:s,needsRewrite:false});
 assert.equal((await login(rotated,password,await code(s))).id,rotated.id);
 const rewrapped=(await db.users.findUnique({where:{id:rotated.id}})).mfaSecret;
 assert.match(rewrapped,/^uoc-totp-v1\.ci-current\./);
 assert.equal(decryptTotpSecret(rotated.id,rewrapped).secret,s);
 // Copying another user's authenticated ciphertext cannot authenticate even with its actual TOTP.
 await db.users.update({where:{id:other.id},data:{mfaSecret:migrated}});
 assert.equal((await login(other,password,await code(s))).id,undefined);
 const tampered=migrated.split('.');tampered[3]=(tampered[3][0]==='A'?'B':'A')+tampered[3].slice(1);
 await db.users.update({where:{id:legacy.id},data:{mfaSecret:tampered.join('.'),mfaTotpLastStep:null}});
 assert.equal((await login(legacy,password,await code(s))).id,undefined);
 // Same normalized account bucket shares credential and WebAuthn-password option attempts.
 const victim=await mk(),independent=await mk();
 assert.equal(credentialAttemptKey(victim.email),credentialAttemptKey(victim.email.toUpperCase()));
 assert.ok(!credentialAttemptKey(victim.email).includes(victim.email));
 for(let i=0;i<CREDENTIAL_LIMIT/2;i++){
  const result=await login({email:i%2?victim.email.toUpperCase():victim.email},'incorrect-password');
  assert.equal(result.id,undefined);assert.equal(result.error,'Invalid email or password');
  const option=await client()('/api/auth/mfa/webauthn/auth-options',json({email:victim.email,password:'incorrect-password'}));
  assert.equal(option.status,400);
 }
 const bucket=await db.credentialAttempt.findUnique({where:{key:credentialAttemptKey(victim.email)}});assert.equal(bucket.attempts,CREDENTIAL_LIMIT);
 assert.equal((await login(victim,password)).id,undefined);
 assert.equal((await login(independent,password)).id,independent.id);
 const unknown={email:suffix()+'@example.invalid'};
 assert.equal((await login(unknown,'incorrect-password')).error,'Invalid email or password');
 assert.equal((await db.credentialAttempt.findUnique({where:{key:credentialAttemptKey(unknown.email)}})).attempts,1);
 await db.credentialAttempt.update({where:{key:credentialAttemptKey(victim.email)},data:{expiresAt:new Date(Date.now()-1000)}});
 assert.equal((await login(victim,password)).id,victim.id);
 // Legacy bcrypt truncation cannot authorize a longer ambiguous suffix.
 const first='x'.repeat(72),legacyHash=await bcrypt.hash(first,4);
 assert.equal(await comparePassword(first,legacyHash),true);
 assert.equal(await comparePassword(first+'unverified',legacyHash),false);
 assert.equal(await comparePassword(first+'verified',await hashPassword(first+'verified')),true);
 console.log('TOTP encryption and credential HTTP: randomized AEAD, user AAD, tamper/missing key denial, verified legacy migration and key rotation, shared throttle, expiry and legacy password truncation protection passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();const {prismadb}=require('../../lib/prisma.ts');await prismadb.$disconnect();});
