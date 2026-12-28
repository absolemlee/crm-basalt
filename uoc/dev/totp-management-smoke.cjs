const {PrismaClient}=require('@prisma/client');
const {randomBytes,createHash}=require('node:crypto');
const bcrypt=require('bcryptjs');
const assert=require('node:assert/strict');
const otp=require('otplib');
const db=new PrismaClient(), base='http://127.0.0.1:3000';
const opts={createCrypto:()=>new otp.NobleCryptoPlugin(),createBase32:()=>new otp.ScureBase32Plugin()};
const secret=()=>otp.generateSecret({...opts,length:20});
const code=(s,shift=0)=>otp.generate({...opts,secret:s,epoch:Math.floor(Date.now()/1000)+shift});
async function stableStep(){const left=30-(Math.floor(Date.now()/1000)%30);if(left<4)await new Promise(r=>setTimeout(r,(left+1)*1000));}
const suffix=()=>randomBytes(8).toString('hex');
const json=body=>({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
const mfa='/api/user/mfa/';
function client(){
 const cookies=new Map();
 return async(path,options={})=>{
  const headers=new Headers(options.headers);
  if(cookies.size)headers.set('cookie',[...cookies].map(([k,v])=>k+'='+v).join('; '));
  const result=await fetch(base+path,{...options,headers,redirect:'manual',signal:AbortSignal.timeout(120000)});
  for(const c of result.headers.getSetCookie()){const pair=c.split(';')[0],i=pair.indexOf('=');const k=pair.slice(0,i),v=pair.slice(i+1);if(v)cookies.set(k,v);else cookies.delete(k);}
  return result;
 };
}
async function login(req,user,password,mfaCode=''){
 const csrf=await(await req('/api/auth/csrf')).json();
 await req('/api/auth/callback/credentials',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrfToken:csrf.csrfToken,email:user.email,password,mfaCode,callbackUrl:base+'/sign-in',json:'true'})});
 return (await(await req('/api/auth/session')).json()).user?.id;
}
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const team=await db.team.create({data:{name:'Synthetic TOTP',slug:'totp-'+suffix(),subscription_plan:'STARTER'}});
 const password='Synthetic-'+suffix();
 const hash=await bcrypt.hash(createHash('sha256').update(password).digest('hex'),12);
 async function mk(role='MEMBER',s=null){return db.users.create({data:{email:'totp-'+suffix()+'@example.invalid',name:'Synthetic TOTP',password:hash,userStatus:'ACTIVE',team_id:team.id,team_role:role,termsAccepted:true,...(s?{mfaEnabled:true,mfaMethod:'TOTP',mfaSecret:s}:{})}})}
 const user=await mk(), other=await mk(), browser=client(), foreign=client(), anon=client();
 assert.equal(await login(browser,user,password),user.id);assert.equal(await login(foreign,other,password),other.id);
 assert.equal((await anon(mfa+'setup',json({currentPassword:password}))).status,401);
 assert.equal((await browser(mfa+'setup',json({}))).status,403);
 async function setup(req,proof={currentPassword:password}){const res=await req(mfa+'setup',json(proof));assert.equal(res.status,200,await res.clone().text());assert.equal(res.headers.get('cache-control'),'no-store');return (await res.json()).secret}
 async function confirm(req,s,c){return req(mfa+'verify',json({secret:s,code:c||await code(s)}))}
 const own=await setup(browser), different=await setup(foreign);
 assert.equal((await confirm(browser,different)).status,400);
 const forged=secret();assert.equal((await confirm(browser,forged)).status,400);
 const replaced=await setup(browser);assert.equal((await confirm(browser,own)).status,400);
 await db.mfaChallenge.update({where:{key:user.id+':totp-register'},data:{expiresAt:new Date(Date.now()-1000)}});
 assert.equal((await confirm(browser,replaced)).status,400);
 const fresh=await setup(browser);await stableStep();const oldCode=await code(fresh,-30);
 const enrolled=await confirm(browser,fresh,oldCode);assert.equal(enrolled.status,200,await enrolled.clone().text());
 assert.equal((await(await browser('/api/auth/session')).json()).user,undefined);
 const stored=(await db.users.findUnique({where:{id:user.id}})).mfaSecret;
 assert.match(stored,/^uoc-totp-v1\.ci-current\./);assert.notEqual(stored,fresh);
 // Enrollment proof counts as used. Exercise expiry rollover without waiting a minute.
 const limited=await login(client(),user,password,await code(fresh));assert.equal(limited,undefined);
 await db.mfaChallenge.update({where:{key:user.id+':totp-attempts'},data:{expiresAt:new Date(Date.now()-1000)}});
 assert.equal(await login(client(),user,password,oldCode),undefined);
 const newCode=await code(fresh);
 const a=client(),b=client();
 const outcomes=await Promise.all([login(a,user,password,newCode),login(b,user,password,newCode)]);
 assert.equal(outcomes.filter(id=>id===user.id).length,1);
 const logged=outcomes[0]===user.id?a:b;
 await db.mfaChallenge.update({where:{key:user.id+':management-attempts'},data:{expiresAt:new Date(Date.now()-1000)}});
 assert.equal((await logged(mfa+'setup',json({currentPassword:password}))).status,403);
 assert.equal((await logged(mfa+'webauthn/register-options',json({currentPassword:password}))).status,403);
 assert.equal((await logged(mfa+'disable',json({method:'all',currentPassword:password}))).status,403);
 assert.deepEqual(await(await logged('/api/activity')).json(),[]);
 // Test removal while retaining authenticator app, with fresh existing code.
 const s=secret(), admin=await mk('ADMIN',s), adminClient=client();
 await db.authenticator.create({data:{credentialID:suffix(),publicKey:'synthetic',counter:0,transports:[],userId:admin.id}});
 await stableStep();assert.equal(await login(adminClient,admin,password,await code(s,-30)),admin.id);
 assert.equal((await adminClient(mfa+'disable',json({method:'all',currentPassword:password,existingCode:await code(s)}))).status,403);
 const remove=await adminClient(mfa+'disable',json({method:'webauthn',currentPassword:password,existingCode:await code(s)}));
 assert.equal(remove.status,200,await remove.clone().text());
 assert.equal(await db.authenticator.count({where:{userId:admin.id}}),0);
 const record=await db.users.findUnique({where:{id:admin.id}});
 assert.equal(record.mfaEnabled,true);assert.equal(record.mfaMethod,'TOTP');
 assert.equal((await(await adminClient('/api/auth/session')).json()).user,undefined);
 assert.ok(await db.systemActivity.count({where:{action:'MFA_TOTP_ENROLLED',userId:user.id}}));
 assert.ok(await db.systemActivity.count({where:{action:'MFA_FACTORS_CHANGED',userId:admin.id}}));
 console.log('Synthetic TOTP enrollment binding, expiry/replacement, cross-user/forged rejection, per-account throttle, atomic concurrent replay, management reauthentication, privileged last-factor retention, session revocation and audit read/write passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
