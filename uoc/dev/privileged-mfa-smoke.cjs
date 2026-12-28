const {PrismaClient}=require('@prisma/client');
const {randomBytes,createHash}=require('node:crypto');
const bcrypt=require('bcryptjs');
const otp=require('otplib');
const assert=require('node:assert/strict');
const db=new PrismaClient(),base='http://127.0.0.1:3000';
const suffix=()=>randomBytes(8).toString('hex');
const hash=s=>createHash('sha256').update(s).digest('hex');
const opts={createCrypto:()=>new otp.NobleCryptoPlugin(),createBase32:()=>new otp.ScureBase32Plugin()};
const code=(secret,shift=0)=>otp.generate({...opts,secret,epoch:Math.floor(Date.now()/1000)+shift});
const json=body=>({method:'POST',headers:{'content-type':'application/json',origin:base},body:JSON.stringify(body)});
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
async function login(req,user,password,mfaCode=''){
 const csrf=await(await req('/api/auth/csrf')).json();
 await req('/api/auth/callback/credentials',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrfToken:csrf.csrfToken,email:user.email,password,mfaCode,callbackUrl:base+'/dashboard',json:'true'})});
 return (await(await req('/api/auth/session')).json()).user?.id;
}
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const team=await db.team.create({data:{name:'Synthetic privileged enrollment',slug:'priv-'+suffix(),subscription_plan:'STARTER'}});
 const password='Synthetic-'+suffix(),pwHash=await bcrypt.hash(hash(password),12);
 const mk=(role='ADMIN',extra={})=>db.users.create({data:{email:suffix()+'@example.invalid',password:pwHash,userStatus:'ACTIVE',team_id:team.id,team_role:role,...extra}});
 const user=await mk(),browser=client(),anon=client(),bootstrap='/api/user/mfa/bootstrap',mfa='/api/user/mfa/';
 const lead=await db.crm_Leads.create({data:{team_id:team.id,lastName:'Synthetic bootstrap lead',assigned_to:user.id}});
 assert.equal((await anon(bootstrap)).status,401);
 assert.equal(await login(browser,user,password),undefined);
 const status=await(await browser(bootstrap)).json();assert.deepEqual(status,{required:true,needsPassword:false});
 assert.equal((await browser('/api/admin/api-keys',json({name:'Denied bootstrap key'}))).status,401);
 assert.equal((await browser('/api/crm/leads/list',json({ids:[lead.id]}))).status,401);
 assert.equal((await browser('/api/user/'+user.id)).status,401);
 assert.equal((await browser(mfa+'recovery',json({action:'generate',currentPassword:password}))).status,401);
 assert.equal((await browser('/api/user/oauth-links')).status,401);
 assert.equal((await browser('/api/user/set-password',json({currentPassword:password,newPassword:'Changed-'+suffix()}))).status,403);
 assert.equal((await browser(mfa+'setup',json({currentPassword:'incorrect'}))).status,403);
 const raw='sk_live_'+randomBytes(16).toString('hex');
 await db.crm_ApiKeys.create({data:{tenant_id:team.id,created_by:user.id,name:'Legacy dirty issuer',key_prefix:raw.slice(0,12),key_hash:await bcrypt.hash(raw,10),status:'ACTIVE'}});
 const keyPath='/api/v1/leads/'+lead.id, keyOpts={headers:{authorization:'Bearer '+raw}};
 assert.equal((await anon(keyPath,keyOpts)).status,401);
 const enrollment=await browser(mfa+'setup',json({currentPassword:password}));
 assert.equal(enrollment.status,200,await enrollment.clone().text());
 const s=(await enrollment.json()).secret;
 const left=30-(Math.floor(Date.now()/1000)%30);if(left<5)await new Promise(r=>setTimeout(r,(left+1)*1000));
 const enrolled=await browser(mfa+'verify',json({secret:s,code:await code(s,-30)}));
 assert.equal(enrolled.status,200,await enrolled.clone().text());
 assert.equal((await browser(bootstrap)).status,401);
 assert.equal(await login(client(),user,password),undefined);
 const full=client();assert.equal(await login(full,user,password,await code(s)),user.id);
 assert.equal((await(await full(bootstrap)).json()).required,false);
 assert.equal((await full('/api/crm/leads/list',json({ids:[lead.id]}))).status,200);
 assert.equal((await full('/api/admin/api-keys',json({name:'MFA issued'}))).status,200);
 assert.equal((await anon(keyPath,keyOpts)).status,200);
 // Existing session without the MFA proof cannot acquire privileges by a role flip.
 const member=await mk('MEMBER'),memberBrowser=client();assert.equal(await login(memberBrowser,member,password),member.id);
 await db.users.update({where:{id:member.id},data:{team_role:'ADMIN'}});
 assert.equal((await(await memberBrowser('/api/auth/session')).json()).user,undefined);
 assert.equal((await memberBrowser('/api/admin/api-keys',json({name:'No elevation'}))).status,401);
 assert.equal((await(await memberBrowser(bootstrap)).json()).required,true);
 // Forced-password privileged bootstrap permits only the password change until reset.
 const forced=await mk('OWNER',{mustChangePassword:true}),forcedBrowser=client();
 assert.equal(await login(forcedBrowser,forced,password),undefined);
 assert.deepEqual(await(await forcedBrowser(bootstrap)).json(),{required:true,needsPassword:true});
 assert.equal((await forcedBrowser(mfa+'setup',json({currentPassword:password}))).status,401);
 const replacement='Replacement-'+suffix();
 assert.equal((await forcedBrowser('/api/user/set-password',json({currentPassword:'incorrect',newPassword:replacement}))).status,400);
 assert.equal((await forcedBrowser('/api/user/set-password',json({currentPassword:password,newPassword:replacement}))).status,200);
 assert.equal((await forcedBrowser(bootstrap)).status,401);
 const again=client();assert.equal(await login(again,forced,replacement),undefined);
 assert.deepEqual(await(await again(bootstrap)).json(),{required:true,needsPassword:false});
 console.log('Privileged MFA HTTP: restricted credential bootstrap, CRM/admin/key/management denial, actual TOTP enrollment and proof, issuer standing, role elevation, forced-password reset and session revocation passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
