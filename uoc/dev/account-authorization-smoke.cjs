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
const path=id=>'/api/user/'+id;
function redacted(value){
 for(const field of ['password','mfaSecret','mfaBackupCodes','resetToken','resetTokenExpires','session_version'])assert.equal(value[field],undefined,field+' leaked');
}
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:'Synthetic accounts A',slug:'user-a-'+suffix(),subscription_plan:'STARTER',allowed_modules:['dashboard']}});
 const b=await db.team.create({data:{name:'Synthetic accounts B',slug:'user-b-'+suffix(),subscription_plan:'STARTER'}});
 const department=await db.team.create({data:{name:'Synthetic department',slug:'user-dept-'+suffix(),team_type:'DEPARTMENT',parent_id:a.id,subscription_plan:'STARTER'}});
 const foreignDepartment=await db.team.create({data:{name:'Foreign department',slug:'user-dept-b-'+suffix(),team_type:'DEPARTMENT',parent_id:b.id,subscription_plan:'STARTER'}});
 const [member,admin,peer,foreign,owner,platform,move,legacy,change]=await Promise.all([
  fixture(a,'MEMBER'),fixture(a,'ADMIN'),fixture(a,'MEMBER'),fixture(b,'MEMBER'),fixture(a,'OWNER'),fixture(a,'PLATFORM_ADMIN'),fixture(a,'MEMBER'),fixture(a,'MEMBER',true),fixture(a,'MEMBER')
 ]);
 const anon=client(), own=path(member.user.id), other=path(peer.user.id), foreignPath=path(foreign.user.id);
 assert.equal((await anon(own)).status,401);
 let res=await member.req(own);assert.equal(res.status,200);redacted((await res.json())[0]);
 assert.equal((await member.req(other)).status,403);
 assert.equal((await member.req(foreignPath)).status,403);
 res=await admin.req(other);assert.equal(res.status,200);redacted((await res.json())[0]);
 assert.equal((await admin.req(foreignPath)).status,403);
 for(const [method,url,body] of [
  ['PUT',other+'/updateprofile',{name:'changed'}],['PUT',other+'/set-language',{language:'en'}],['PUT',other+'/setnewpass',{password:'password123',cpassword:'password123'}],
  ['POST',other+'/setOpenAi',{secretKey:'synthetic',organizationId:'synthetic'}],['POST',other+'/modules',{modules:['dashboard']}],
  ['PUT','/api/users/'+peer.user.id+'/modules',{modules:['dashboard']}],['PATCH',other+'/role',{team_role:'PLATFORM_ADMIN'}],
  ['POST','/api/user/activateAdmin/'+member.user.id,{}],['POST','/api/user/deactivate/'+peer.user.id,{}],
  ['POST',other+'/admin-reset-password',{}],['POST','/api/user/inviteuser',{name:'synthetic',email:'invalid@example.invalid',language:'en'}],
  ['PUT','/api/users/'+peer.user.id+'/department',{organizationId:a.id,departmentId:department.id}]
 ]){res=await member.req(url,json(method,body));assert.equal(res.status,403,method+' '+url+' '+await res.text())}
 for(const [method,url,body] of [
  ['POST','/api/user/deactivate/'+foreign.user.id,{}],['POST',foreignPath+'/modules',{modules:['dashboard']}],
  ['POST',foreignPath+'/admin-reset-password',{}],['PATCH',foreignPath+'/role',{team_role:'MEMBER'}],
  ['PATCH',path(owner.user.id)+'/role',{team_role:'MEMBER'}],['PATCH',other+'/role',{team_role:'PLATFORM_ADMIN'}],
  ['PATCH',other+'/role',{team_role:'OWNER'}],['POST','/api/user/activateAdmin/'+peer.user.id,{}],
  ['PUT','/api/users/'+peer.user.id+'/department',{organizationId:a.id,departmentId:foreignDepartment.id}],
  ['POST','/api/user/inviteuser',{name:'synthetic',email:'invalid@example.invalid',language:'en',role:'PLATFORM_ADMIN'}]
 ]){res=await admin.req(url,json(method,body));assert.equal(res.status,403,method+' '+url+' '+await res.text())}
 res=await admin.req('/api/user/inviteuser',json('POST',{name:'synthetic',email:foreign.user.email,language:'en',role:'MEMBER'}));assert.equal(res.status,409);
 assert.equal((await admin.req('/api/admin/users')).status,403);
 assert.equal((await legacy.req('/api/admin/users')).status,403);
 assert.equal((await platform.req('/api/admin/users')).status,200);
 res=await admin.req(other+'/modules',json('POST',{modules:['unknown-module']}));assert.equal(res.status,400);
 res=await admin.req(other+'/modules',json('POST',{modules:['dashboard']}));assert.equal(res.status,200,await res.clone().text());redacted(await res.json());
 assert.deepEqual((await db.users.findUnique({where:{id:peer.user.id}})).assigned_modules,['dashboard']);
 assert.equal((await(await peer.req('/api/auth/session')).json()).user,undefined);
 res=await admin.req('/api/users/'+move.user.id+'/department',json('PUT',{departmentId:department.id,organizationId:a.id,role:'MEMBER'}));assert.equal(res.status,200,await res.clone().text());
 assert.equal((await db.users.findUnique({where:{id:move.user.id}})).team_id,department.id);
 assert.equal((await(await move.req('/api/auth/session')).json()).user,undefined);
 res=await member.req(own+'/set-language',json('PUT',{language:'en'}));assert.equal(res.status,200);
 assert.equal((await change.req(path(change.user.id)+'/setnewpass',json('PUT',{password:'new-Password-123',cpassword:'new-Password-123',currentPassword:'incorrect'}))).status,403);
 res=await change.req(path(change.user.id)+'/setnewpass',json('PUT',{password:'new-Password-123',cpassword:'new-Password-123',currentPassword:change.password}));assert.equal(res.status,200,await res.clone().text());redacted(await res.json());
 assert.equal((await(await change.req('/api/auth/session')).json()).user,undefined);
 res=await platform.req('/api/admin/users',json('POST',{name:peer.user.name,email:peer.user.email,password:'unused-123'}));assert.equal(res.status,200,await res.clone().text());redacted(await res.json());
 assert.equal((await db.users.findUnique({where:{id:peer.user.id}})).is_admin,true);
 res=await platform.req('/api/admin/users?id='+peer.user.id,{method:'DELETE'});assert.equal(res.status,200);
 assert.equal((await db.users.findUnique({where:{id:peer.user.id}})).is_admin,false);
 const auditBefore=await db.systemActivity.count({where:{userId:member.user.id}});
 assert.equal((await member.req(own,{method:'DELETE'})).status,409);
 assert.equal((await admin.req(foreignPath,{method:'DELETE'})).status,403);
 assert.ok(await db.systemActivity.count({where:{userId:member.user.id}})>=auditBefore);
 assert.ok(await db.users.findUnique({where:{id:member.user.id}}));
 res=await admin.req('/api/user/deactivate/'+peer.user.id,json('POST',{}));assert.equal(res.status,200,await res.clone().text());redacted(await res.json());
 assert.equal((await db.users.findUnique({where:{id:peer.user.id}})).userStatus,'INACTIVE');
 assert.equal((await db.users.findUnique({where:{id:foreign.user.id}})).team_id,b.id);
 assert.ok(await db.systemActivity.count({where:{action:'ACCOUNT_INACTIVE',team_id:a.id,userId:admin.user.id}}));
 assert.ok(await db.systemActivity.count({where:{action:'ACCOUNT_MODULES_CHANGED',team_id:a.id}}));
 console.log('Synthetic account redaction, self-only changes, cross-tenant and hierarchical administrative denials, module/department scope, password and session revocation, explicit platform privileges, purge denial and preserved audit passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
