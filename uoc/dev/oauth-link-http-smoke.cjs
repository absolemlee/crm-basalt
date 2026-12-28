const {PrismaClient}=require('@prisma/client');
const {randomBytes,createHash}=require('node:crypto');
const bcrypt=require('bcryptjs');
const assert=require('node:assert/strict');
const db=new PrismaClient(),base='http://127.0.0.1:3000';
const origin=new URL(process.env.NEXTAUTH_URL).origin;
const suffix=()=>randomBytes(8).toString('hex');
function client(){
 const jar=new Map();
 return async(path,options={})=>{
  const headers=new Headers(options.headers);
  if(jar.size)headers.set('cookie',[...jar].map(([k,v])=>k+'='+v).join('; '));
  const r=await fetch(base+path,{...options,headers,redirect:'manual',signal:AbortSignal.timeout(120000)});
  for(const c of r.headers.getSetCookie()){const pair=c.split(';')[0],i=pair.indexOf('=');if(pair.slice(i+1))jar.set(pair.slice(0,i),pair.slice(i+1));else jar.delete(pair.slice(0,i));}
  return r;
 };
}
const post=(body,from=origin)=>({method:'POST',headers:{'content-type':'application/json',origin:from},body:JSON.stringify(body)});
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 await db.systemAuthConfig.upsert({where:{provider:'facebook'},create:{provider:'facebook',clientId:'synthetic-app',clientSecret:'synthetic-not-a-real-secret',enabled:true},update:{clientId:'synthetic-app',clientSecret:'synthetic-not-a-real-secret',enabled:true}});
 const browser=client(),anon=client(), path='/api/user/oauth-links';
 const providers=await(await browser('/api/auth/providers')).json();assert.ok(providers.facebook);assert.ok(providers.credentials);
 assert.equal((await anon(path)).status,401);
 assert.equal((await anon(path,post({action:'start',provider:'facebook'}))).status,401);
 const password='Synthetic-'+suffix();
 const hash=await bcrypt.hash(createHash('sha256').update(password).digest('hex'),12);
 const team=await db.team.create({data:{name:'Synthetic Link HTTP',slug:'link-'+suffix(),subscription_plan:'STARTER'}});
 const user=await db.users.create({data:{email:suffix()+'@example.invalid',password:hash,userStatus:'ACTIVE',team_id:team.id,team_role:'MEMBER'}});
 const csrf=await(await browser('/api/auth/csrf')).json();
 await browser('/api/auth/callback/credentials',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrfToken:csrf.csrfToken,email:user.email,password,callbackUrl:base+'/sign-in',json:'true'})});
 assert.equal((await(await browser('/api/auth/session')).json()).user?.id,user.id);
 assert.equal((await browser(path,post({action:'start',provider:'facebook',currentPassword:password},'https://wrong.example'))).status,403);
 assert.equal((await browser(path,post({action:'start',provider:'facebook'}))).status,403);
 const start=await browser(path,post({action:'start',provider:'facebook',currentPassword:password,subject:'client-forged'}));assert.equal(start.status,200,await start.clone().text());
 assert.ok(start.headers.getSetCookie().some(c=>/uoc-oauth-link=.*HttpOnly/i.test(c)));
 assert.equal((await browser(path,post({action:'confirm',provider:'facebook',identityKey:'client-forged'}))).status,409);
 assert.equal(await db.oAuthIdentity.count({where:{userId:user.id}}),0);
 assert.equal((await browser(path,post({action:'cancel'}))).status,200);
 assert.equal(await db.oAuthLinkIntent.count({where:{userId:user.id}}),0);
 await db.systemAuthConfig.update({where:{provider:'facebook'},data:{enabled:false}});
 const disabled=await(await browser('/api/auth/providers')).json();assert.equal(disabled.facebook,undefined);
 console.log('OAuth HTTP route: configured provider discovery, anonymous denial, Origin check, password reauth, secure intent, forged subject denial, cancel and disabled provider passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
