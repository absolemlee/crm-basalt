const {PrismaClient}=require('@prisma/client');
const bcrypt=require('bcryptjs');
const {randomBytes,createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const db=new PrismaClient();
const base='http://127.0.0.1:3000';
const cookies=new Map();
async function req(path,opts={},authenticated=true){
 const headers=new Headers(opts.headers);
 if(authenticated)headers.set('cookie',[...cookies].map(([k,v])=>k+'='+v).join('; '));
 const r=await fetch(base+path,{...opts,headers,redirect:'manual',signal:AbortSignal.timeout(120000)});
 if(authenticated)for(const c of r.headers.getSetCookie()){const pair=c.split(';')[0];const i=pair.indexOf('=');cookies.set(pair.slice(0,i),pair.slice(i+1));}
 return r;
}
(async()=>{
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const password=randomBytes(24).toString('hex');
 const team=await db.team.create({data:{name:'UOC synthetic team',slug:'uoc-smoke-'+randomBytes(6).toString('hex')}});
 const user=await db.users.create({data:{email:'uoc-'+randomBytes(6).toString('hex')+'@example.invalid',name:'Synthetic Operator',password:await bcrypt.hash(createHash('sha256').update(password).digest('hex'),12),userStatus:'ACTIVE',team_id:team.id,team_role:'MEMBER',termsAccepted:true}});
 const lead=await db.crm_Leads.create({data:{lastName:'Synthetic Lead',team_id:team.id,assigned_to:user.id}});
 console.log('Synthetic fixtures created');
 const anon=await req('/api/crm/leads/list',{},false);assert.equal(anon.status,401);
 const csrf=await (await req('/api/auth/csrf')).json();assert.ok(csrf.csrfToken);
 const login=await req('/api/auth/callback/credentials',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrfToken:csrf.csrfToken,email:user.email,password,callbackUrl:base+'/sign-in',json:'true'})});
 assert.ok(login.status<400,'Login HTTP '+login.status);
 const session=await (await req('/api/auth/session')).json();assert.equal(session.user?.id,user.id);
 console.log('Authenticated credentials session verified');
 const list=await req('/api/crm/leads/list');assert.equal(list.status,200);assert.ok((await list.json()).some(x=>x.id===lead.id));
 const email='contact-'+randomBytes(6).toString('hex')+'@example.invalid';
 const create=await req('/api/crm/contacts',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({first_name:'Synthetic',last_name:'Contact',email,status:true})});
 assert.equal(create.status,200,'Contact create failed');
 const contact=(await create.json()).newContact;assert.ok(contact?.id);
 const saved=await db.crm_Contacts.findUnique({where:{id:contact.id}});assert.equal(saved.email,email);assert.equal(saved.team_id,team.id);
 const del=await req('/api/crm/contacts/'+contact.id,{method:'DELETE'});assert.equal(del.status,200);assert.equal(await db.crm_Contacts.findUnique({where:{id:contact.id}}),null);
 console.log('CRM lead read, contact create/persistence/delete passed');
 for(const path of ['/api/billing/surge/checkout','/api/v1/agent/purchase/test','/api/webhooks/surge','/api/surge-portal/test'])assert.equal((await req(path,{method:'POST'},false)).status,410,path);
 for(const method of ['GET','POST'])assert.equal((await req('/api/auth/thirdweb/is-logged-in',{method},false)).status,410);
 assert.equal((await (await req('/api/auth/session')).json()).user?.id,user.id);
 console.log('Retired blockchain routes denied');
})().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>db.$disconnect());
