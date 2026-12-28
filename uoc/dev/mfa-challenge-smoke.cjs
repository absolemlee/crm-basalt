const { PrismaClient } = require('@prisma/client');
const { randomBytes, createHash, generateKeyPairSync, sign } = require('node:crypto');
const { encodeCBOR } = require('@levischuck/tiny-cbor');
const bcrypt = require('bcryptjs');
const assert = require('node:assert/strict');
const db = new PrismaClient();
const base = 'http://127.0.0.1:3000';
const sha = s => createHash('sha256').update(s).digest();
const b64 = s => Buffer.from(s).toString('base64url');
const random = () => randomBytes(32).toString('base64url');
const json = (body) => ({method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body)});
const auth = '/api/auth/mfa/webauthn/';
const enroll = '/api/user/mfa/webauthn/';
function client(){
  const cookies=new Map();
  return async(path,opts={})=>{
    const headers=new Headers(opts.headers);
    if(cookies.size)headers.set('cookie',[...cookies].map(([k,v])=>k+'='+v).join('; '));
    const result=await fetch(base+path,{...opts,headers,redirect:'manual',signal:AbortSignal.timeout(120000)});
    for(const c of result.headers.getSetCookie()){const pair=c.split(';')[0];const i=pair.indexOf('=');const k=pair.slice(0,i),v=pair.slice(i+1);if(v)cookies.set(k,v);else cookies.delete(k)}
    return result;
  };
}
async function login(req,user,password,mfaToken=''){
  const csrf=await(await req('/api/auth/csrf')).json();
  await req('/api/auth/callback/credentials',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrfToken:csrf.csrfToken,email:user.email,password,mfaToken,callbackUrl:base+'/sign-in',json:'true'})});
  return (await(await req('/api/auth/session')).json()).user?.id;
}
function credential(){
  const { publicKey, privateKey }=generateKeyPairSync('ec',{ namedCurve:'prime256v1' });
  const jwk=publicKey.export({format:'jwk'});
  const cose=Buffer.from(encodeCBOR(new Map([[1,2],[3,-7],[-1,1],[-2,Buffer.from(jwk.x,'base64url')],[-3,Buffer.from(jwk.y,'base64url')]])));
  const id=randomBytes(32);
  const clientData=(type,challenge,origin=base)=>Buffer.from(JSON.stringify({type,challenge,origin,crossOrigin:false}));
  const header=(flags,counter)=>{const h=Buffer.alloc(37);sha('127.0.0.1').copy(h);h[32]=flags;h.writeUInt32BE(counter,33);return h};
  return {
    registration(challenge){
      const cd=clientData('webauthn.create',challenge);
      const len=Buffer.alloc(2);len.writeUInt16BE(id.length);
      const data=Buffer.concat([header(0x45,0),Buffer.alloc(16),len,id,cose]);
      const att=encodeCBOR(new Map([['fmt','none'],['attStmt',new Map()],['authData',data]]));
      return {id:b64(id),rawId:b64(id),type:'public-key',response:{clientDataJSON:b64(cd),attestationObject:b64(att),transports:['internal']},clientExtensionResults:{}};
    },
    assertion(challenge,counter=0,flags=0x05,origin=base){
      const cd=clientData('webauthn.get',challenge,origin);
      const data=header(flags,counter);
      const signature=sign('sha256',Buffer.concat([data,sha(cd)]),privateKey);
      return {id:b64(id),rawId:b64(id),type:'public-key',response:{clientDataJSON:b64(cd),authenticatorData:b64(data),signature:b64(signature)},clientExtensionResults:{}};
    }
  };
}
async function main(){
  assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
  const team=await db.team.create({data:{name:'Synthetic MFA',slug:'mfa-'+randomBytes(8).toString('hex'),subscription_plan:'STARTER'}});
  const password=random();
  const mk=async()=>db.users.create({data:{email:'mfa-'+randomBytes(8).toString('hex')+'@example.invalid',name:'Synthetic MFA',password:await bcrypt.hash(sha(password).toString('hex'),12),userStatus:'ACTIVE',team_id:team.id,team_role:'MEMBER',termsAccepted:true}});
  const user=await mk(), other=await mk();
  const browser=client(), foreign=client(), anon=client(), passkey=credential();
  assert.equal(await login(browser,user,password),user.id);
  assert.equal(await login(foreign,other,password),other.id);
  assert.equal((await anon(enroll+'register-options',json({currentPassword:password}))).status,401);
  const options=await(await browser(enroll+'register-options',json({currentPassword:password}))).json();
  assert.equal(options.authenticatorSelection.userVerification,'required');
  const fake=random();
  assert.equal((await browser(enroll+'register-verify',json({body:passkey.registration(fake),challenge:fake}))).status,400);
  assert.equal((await foreign(enroll+'register-verify',json({body:passkey.registration(options.challenge),challenge:options.challenge}))).status,400);
  const registered=await browser(enroll+'register-verify',json({body:passkey.registration(options.challenge),challenge:options.challenge}));
  assert.equal(registered.status,200,await registered.text());
  assert.equal(await db.authenticator.count({where:{userId:user.id}}),1);
  assert.equal((await(await browser('/api/auth/session')).json()).user,undefined);
  assert.equal(await login(client(),user,password),undefined);
  assert.equal((await anon(auth+'auth-options',json({email:user.email,password:'incorrect'}))).status,400);
  async function issue(){const res=await anon(auth+'auth-options',json({email:user.email,password}));assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'no-store');return (await res.json()).challenge}
  function verify(challenge,body=passkey.assertion(challenge),email=user.email){return anon(auth+'auth-verify',json({body,challenge,email}))}
  const old=await issue(), current=await issue();
  assert.equal((await verify(old)).status,400);
  assert.equal((await verify(fake)).status,400);
  assert.equal((await verify(current,passkey.assertion(current),other.email)).status,400);
  assert.equal((await verify(current,passkey.assertion(current,0,0x01))).status,400); // no UV
  assert.equal((await verify(current)).status,400); // consumed failed verification
  const expired=await issue();
  await db.mfaChallenge.update({where:{key:user.id+':webauthn-auth'},data:{expiresAt:new Date(Date.now()-1000)}});
  assert.equal((await verify(expired)).status,400);
  const revoked=await issue();
  await db.users.update({where:{id:user.id},data:{session_version:{increment:1}}});
  assert.equal((await verify(revoked)).status,400);
  const wrongOrigin=await issue();
  assert.equal((await verify(wrongOrigin,passkey.assertion(wrongOrigin,0,0x05,'https://example.invalid'))).status,400);
  const fresh=await issue();
  const assertion=passkey.assertion(fresh,0); // counterless authenticator must still be one-use
  const outcomes=await Promise.all([verify(fresh,assertion),verify(fresh,assertion)]);
  assert.deepEqual(outcomes.map(r=>r.status).sort(),[200,400]);
  const accepted=outcomes.find(r=>r.status===200);
  assert.equal(accepted.headers.get('cache-control'),'no-store');
  const receipt=(await accepted.json()).mfaToken;
  await db.users.update({where:{id:other.id},data:{mfaEnabled:true,session_version:{increment:1}}});
  assert.equal(await login(client(),other,password,receipt),undefined);
  assert.equal(await login(client(),user,password,receipt),user.id);
  assert.equal(await login(client(),user,password,receipt),undefined);
  const newChallenge=await issue();
  const newReceipt=(await(await verify(newChallenge)).json()).mfaToken;
  assert.ok(newReceipt);
  await db.users.update({where:{id:user.id},data:{session_version:{increment:1}}});
  assert.equal(await login(client(),user,password,newReceipt),undefined);
  console.log('Synthetic real ES256 passkey registration/authentication, cross-user/forged/replaced/expired/revoked challenge, user verification/origin, concurrent replay and one-use login proof passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
