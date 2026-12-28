const {PrismaClient}=require('@prisma/client');
const {randomBytes,createHash,generateKeyPairSync,sign}=require('node:crypto');
const {encodeCBOR}=require('@levischuck/tiny-cbor');
const otp=require('otplib');
const assert=require('node:assert/strict');
const db=new PrismaClient(),base='http://127.0.0.1:3000',origin=new URL(process.env.NEXTAUTH_URL).origin;
const random=()=>randomBytes(32).toString('base64url');
const sha=s=>createHash('sha256').update(s).digest();
const hash=s=>sha(s).toString('hex');
const b64=s=>Buffer.from(s).toString('base64url');
const ns=hash(JSON.stringify(['facebook','synthetic-step-app']));
const endpoint='/api/auth/oauth-stepup';
const opts={createCrypto:()=>new otp.NobleCryptoPlugin(),createBase32:()=>new otp.ScureBase32Plugin()};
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
async function login(req,code='',receipt=''){
 const csrf=await(await req('/api/auth/csrf')).json();
 await req('/api/auth/callback/oauth-stepup',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrfToken:csrf.csrfToken,code,receipt,callbackUrl:base+'/dashboard',json:'true'})});
 return (await(await req('/api/auth/session')).json()).user?.id;
}
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 await db.systemAuthConfig.upsert({where:{provider:'facebook'},create:{provider:'facebook',clientId:'synthetic-step-app',clientSecret:'fixture-only',enabled:true},update:{clientId:'synthetic-step-app',clientSecret:'fixture-only',enabled:true}});
 const team=await db.team.create({data:{name:'Synthetic OAuth Step',slug:'step-'+random(),subscription_plan:'STARTER'}});
 const secret=otp.generateSecret({...opts,length:20});
 const user=await db.users.create({data:{email:random()+'@example.invalid',userStatus:'ACTIVE',team_id:team.id,team_role:'ADMIN',mfaEnabled:true,mfaSecret:secret,mfaMethod:'TOTP'}});
 const other=await db.users.create({data:{email:random()+'@example.invalid',userStatus:'ACTIVE',team_id:team.id,team_role:'MEMBER',mfaEnabled:true,mfaMethod:'WEBAUTHN'}});
 async function fixture(u,expires=300000){
  const identityKey=hash(JSON.stringify([ns,'facebook',u.id]));
  await db.oAuthIdentity.upsert({where:{identityKey},create:{identityKey,userId:u.id,provider:'facebook'},update:{}});
  const token=random(),state={tokenHash:hash(token),identityKey,provider:'facebook',namespace:ns,sessionVersion:u.session_version,expiresAt:new Date(Date.now()+expires),challengeHash:null,receiptHash:null};
  await db.oAuthStepIntent.upsert({where:{userId:u.id},create:{userId:u.id,...state},update:state});
  return token;
 }
 const expired=await fixture(user,-100);assert.equal((await client(expired)(endpoint)).status,400);
 const token=await fixture(user), req=client(token);
 assert.equal((await client()(endpoint)).status,400);
 assert.equal((await client(random())(endpoint)).status,400);
 assert.equal((await req(endpoint,json({action:'cancel'},'https://foreign.example'))).status,403);
 assert.deepEqual((await(await req(endpoint)).json()).methods,['TOTP']);
 assert.equal((await(await req('/api/auth/session')).json()).user,undefined);
 assert.equal(await login(client(), '123456'),undefined);
 assert.equal(await login(req, '', random()),undefined);
 // Current genuine TOTP is accepted once via the actual credential callback.
 const code=await otp.generate({...opts,secret});
 const logged=await Promise.all([login(client(token),code),login(client(token),code)]);
 assert.equal(logged.filter(x=>x===user.id).length,1);
 assert.equal(await login(client(token),code),undefined);
 const replay=await fixture(user);assert.equal(await login(client(replay),code),undefined);
 await db.systemAuthConfig.update({where:{provider:'facebook'},data:{enabled:false}});
 assert.equal((await client(replay)(endpoint)).status,400);
 await db.systemAuthConfig.update({where:{provider:'facebook'},data:{enabled:true}});
 // Real synthetic ES256 passkey on another linked identity.
 const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=publicKey.export({format:'jwk'});
 const publicCose=Buffer.from(encodeCBOR(new Map([[1,2],[3,-7],[-1,1],[-2,Buffer.from(jwk.x,'base64url')],[-3,Buffer.from(jwk.y,'base64url')]])));
 const credentialID=random();
 await db.authenticator.create({data:{userId:other.id,credentialID,publicKey:b64(publicCose),counter:0,transports:['internal']}});
 const passToken=await fixture(other),pass=client(passToken);
 assert.deepEqual((await(await pass(endpoint)).json()).methods,['WEBAUTHN']);
 const optionResponse=await pass(endpoint,json({action:'options'}));assert.equal(optionResponse.status,200,await optionResponse.clone().text());
 const challenge=(await optionResponse.json()).challenge;
 const cd=Buffer.from(JSON.stringify({type:'webauthn.get',challenge,origin:base,crossOrigin:false}));
 const data=Buffer.alloc(37);sha('127.0.0.1').copy(data);data[32]=5;
 const body={id:credentialID,rawId:credentialID,type:'public-key',response:{clientDataJSON:b64(cd),authenticatorData:b64(data),signature:b64(sign('sha256',Buffer.concat([data,sha(cd)]),privateKey))},clientExtensionResults:{}};
 assert.equal((await client(replay)(endpoint,json({action:'verify',challenge,body}))).status,400);
 const verified=await pass(endpoint,json({action:'verify',challenge,body}));assert.equal(verified.status,200,await verified.clone().text());
 const receipt=(await verified.json()).receipt;
 assert.equal((await pass(endpoint,json({action:'verify',challenge,body}))).status,400);
 assert.equal(await login(client(replay),'',receipt),undefined);
 const both=await Promise.all([login(client(passToken),'',receipt),login(client(passToken),'',receipt)]);
 assert.equal(both.filter(x=>x===other.id).length,1);
 assert.equal(await login(client(passToken),'',receipt),undefined);
 const revToken=await fixture(other);
 await db.users.update({where:{id:other.id},data:{session_version:{increment:1}}});
 assert.equal((await client(revToken)(endpoint)).status,400);
 console.log('OAuth step-up HTTP: no pre-MFA session, expired/foreign/disabled intent, origin denial, real TOTP and ES256 passkey, cross-subject/one-use/concurrent proof and session revocation passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
