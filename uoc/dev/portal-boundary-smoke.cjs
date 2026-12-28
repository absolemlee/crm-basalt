const assert=require('node:assert/strict');
const {PrismaClient}=require('@prisma/client');
const {createHash,randomBytes,createHmac}=require('node:crypto');
const bcrypt=require('bcryptjs');
const {enrolled,mfaCode}=require('./privileged-fixture.cjs');
const db=new PrismaClient(),base='http://127.0.0.1:3000';
const suffix=()=>randomBytes(12).toString('hex'),email=()=>suffix()+'@example.invalid';
const payload=(method,data,headers={})=>({method,headers:{'content-type':'application/json',...headers},body:JSON.stringify(data)});
function client(){
 const cookies=new Map();
 return async(path,opts={})=>{
  const headers=new Headers(opts.headers);
  if(cookies.size)headers.set('cookie',[...cookies].map(([k,v])=>k+'='+v).join('; '));
  const res=await fetch(base+path,{...opts,headers,redirect:'manual',signal:AbortSignal.timeout(120000)});
  for(const c of res.headers.getSetCookie()){const part=c.split(';')[0],i=part.indexOf('=');const k=part.slice(0,i),v=part.slice(i+1);if(v)cookies.set(k,v);else cookies.delete(k);}
  return res;
 };
}
async function fixture(team,role='MEMBER'){
 const password=suffix()+suffix(),user=await db.users.create({data:{name:'Synthetic campaign',email:email(),team_id:team,team_role:role,userStatus:'ACTIVE',
  password:await bcrypt.hash(createHash('sha256').update(password).digest('hex'),12),termsAccepted:true,...enrolled(role)}});
 const req=client(),csrf=await(await req('/api/auth/csrf')).json();
 const login=await req('/api/auth/callback/credentials',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrfToken:csrf.csrfToken,email:user.email,password,mfaCode:await mfaCode(user),callbackUrl:base+'/sign-in',json:'true'})});
 assert.ok(login.status<400);assert.equal((await(await req('/api/auth/session')).json()).user?.id,user.id);
 return{user,req};
}
async function expect(req,path,method,body,status,headers){
 const r=await req(path,method==='GET'||method==='DELETE'?{method,headers}:payload(method,body,headers));assert.equal(r.status,status,method+' '+path+' '+(await r.clone().text()).slice(0,300));return r;
}
const {prismadb}=require('../../lib/prisma.ts');
const {publicMessage,tokenDigest,issueToken}=require('../../lib/portal-access.ts');
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:'Portal A',slug:'portal-a-'+suffix()}}),b=await db.team.create({data:{name:'Portal B',slug:'portal-b-'+suffix()}});
 const [owner,admin,foreign,viewer]=await Promise.all([fixture(a.id),fixture(a.id,'ADMIN'),fixture(b.id,'ADMIN'),fixture(a.id,'VIEWER')]);
 const account=await db.crm_Accounts.create({data:{v:1,name:'Portal account',team_id:a.id,assigned_to:admin.user.id}});
 const contact=await db.crm_Contacts.create({data:{last_name:"Local portal",email:email(),team_id:a.id,accountsIDs:account.id}});
 const peer=await db.crm_Contacts.create({data:{last_name:"Peer contact",email:email(),team_id:a.id,accountsIDs:account.id}});
 const other=await db.crm_Contacts.create({data:{last_name:"Foreign contact",email:email(),team_id:b.id}});
 const legacy=await db.crm_Portal_Token.create({data:{contact_id:contact.id,token:suffix(),permissions:["view_cases"],is_active:true}});
 const auth='/api/portal/auth',cases='/api/portal/cases';
 const invite={action:'invite',contact_id:contact.id,permissions:['view_cases','create_cases']};
 await expect(client(),auth,'POST',invite,401);
 await expect(viewer.req,auth,'POST',invite,401);
 await expect(owner.req,auth,'POST',invite,403);
 await expect(foreign.req,auth,'POST',invite,401);
 await expect(admin.req,auth,'POST',invite,403,{'sec-fetch-site':'cross-site'});
 await expect(client(),auth,'POST',{action:'login',email:contact.email},401);
 await expect(client(),auth,'POST',{action:'login',token:legacy.token},401);
 await expect(client(),cases+'?token='+legacy.token,'GET',null,401);
 await expect(admin.req,auth,'POST',{...invite,permissions:['platform_admin']},400);
 const grant=await(await expect(admin.req,auth,'POST',invite,200)).json();
 assert.match(grant.token,/^uoc-case-[0-9a-f]{64}$/);
 const stored=await db.crm_Portal_Token.findUnique({where:{token:tokenDigest(grant.token)}});assert.equal(stored.team_id,a.id);assert.equal(stored.account_id,account.id);assert.notEqual(stored.token,grant.token);
 const headers={authorization:'Bearer '+grant.token};
 const login=await(await expect(client(),auth,'POST',{action:'login',token:grant.token},200)).json();assert.equal(login.token,undefined);assert.equal(login.contact.email,contact.email);
 const row=(team,con,acc,subject)=>db.crm_Cases.create({data:{case_number:'TEST-'+suffix(),contact_id:con,account_id:acc,team_id:team,subject}});
 const [ownCase,peerCase,foreignCase]=await Promise.all([row(a.id,contact.id,account.id,'Own'),row(a.id,peer.id,account.id,'Peer account'),row(b.id,contact.id,account.id,'Corrupt foreign')]);
 await db.crm_Case_Comments.createMany({data:[{case_id:ownCase.id,body:"Visible",is_public:true},{case_id:ownCase.id,body:"Internal",is_public:false}]});
 const listed=await(await expect(client(),cases,'GET',null,200,headers)).json();
 assert.deepEqual(listed.map(x=>x.id),[ownCase.id]);assert.equal(listed[0].comments.length,1);assert.equal(listed[0].comments[0].body,'Visible');
 const created=await(await expect(client(),cases,'POST',{subject:'New request',description:'Synthetic'},200,headers)).json();
 const newCase=await db.crm_Cases.findUnique({where:{id:created.id}});assert.equal(newCase.team_id,a.id);assert.equal(newCase.contact_id,contact.id);
 const readOnly=await(await expect(admin.req,auth,'POST',{...invite,permissions:['view_cases']},200)).json();
 await expect(client(),cases,'GET',null,401,headers); // previous grant revoked
 await expect(client(),cases,'POST',{subject:'Denied'},403,{authorization:'Bearer '+readOnly.token});
 await db.crm_Portal_Token.update({where:{token:tokenDigest(readOnly.token)},data:{expires_at:new Date(Date.now()-60000)}});
 await expect(client(),cases,'GET',null,401,{authorization:'Bearer '+readOnly.token});
 const current=await(await expect(admin.req,auth,'POST',invite,200)).json();
 await expect(admin.req,auth,'POST',{action:'revoke',contact_id:contact.id},200);
 await expect(client(),cases,'GET',null,401,{authorization:'Bearer '+current.token});
 const board=await db.boards.create({data:{v:1,title:'Foreign portal project',description:'Synthetic',team_id:b.id,user:foreign.user.id}});
 const root='/api/portal',rec=root+'/recipient',message=root+'/message',notify=root+'/send-notification';
 await expect(owner.req,root,'POST',{name:'Forbidden'},403);
 await expect(admin.req,'/api/teams/'+b.id+'/portals','GET',null,403);
 await expect(admin.req,root,'POST',{name:'Foreign project',projectId:board.id},404);
 const p=(await(await expect(admin.req,root,'POST',{name:'Local portal'},200)).json()).portal;
 const q=(await(await expect(foreign.req,root,'POST',{name:'Foreign portal'},200)).json()).portal;
 const lead=await db.crm_Leads.create({data:{lastName:'Portal lead',email:email(),team_id:a.id,assigned_to:owner.user.id}});
 const otherLead=await db.crm_Leads.create({data:{lastName:'Foreign lead',email:email(),team_id:b.id,assigned_to:foreign.user.id}});
 await expect(client(),rec+'?phone=5551234567&portal_id='+p.id,'GET',null,401);
 await expect(owner.req,rec+'?portalId='+p.id,'GET',null,403);
 await expect(foreign.req,rec+'?portalId='+p.id,'GET',null,404);
 await expect(admin.req,rec,'POST',{portalId:p.id,leadIds:[otherLead.id]},404);
 await expect(admin.req,rec,'POST',{portalId:p.id,recipients:[{email:email()}]},409);
 const issued=await(await expect(admin.req,rec,'POST',{portalId:p.id,leadIds:[lead.id]},200)).json();
 const rid=issued.issued[0].recipientId,token=issued.issued[0].token;
 assert.match(token,/^uoc-message-/);
 const storedR=await db.crm_Portal_Recipient.findUnique({where:{id:rid}});assert.equal(storedR.access_token,tokenDigest(token));
 const records=await(await expect(admin.req,rec+'?portalId='+p.id,'GET',null,200)).json();assert.equal(records.recipients[0].access_token,undefined);
 const foreignR=await db.crm_Portal_Recipient.create({data:{portal:q.id,lead:otherLead.id,email:otherLead.email,access_token:suffix()}});
 const msg={portalId:p.id,subject:'Local message',bodyText:'Synthetic private message <img src=x onerror=alert(1)>',recipientIds:[rid]};
 await expect(admin.req,message,'POST',{...msg,recipientIds:[foreignR.id]},404);
 await expect(admin.req,message,'POST',{...msg,sendSms:true},409);
 assert.equal(await db.crm_Portal_Message.count({where:{portal:p.id}}),0);
 const m=(await(await expect(admin.req,message,'POST',msg,200)).json()).message;
 const wrong=await db.crm_Portal_Message.create({data:{portal:q.id,subject:'Foreign secret',body_text:'Foreign'}});
 await db.crm_Portal_Message_Recipient.create({data:{message:wrong.id,recipient:rid}});
 assert.equal((await publicMessage(p.portal_slug,token)).message.id,m.id);assert.equal(await publicMessage(q.portal_slug,token),null);assert.equal(await publicMessage(p.portal_slug,storedR.access_token),null);
 const page=await expect(client(),"/portal/"+p.portal_slug+"/m/"+token,"GET",null,200);const html=await page.text();assert.match(html,/Synthetic private message/);assert.ok(!html.includes("Foreign secret"));
 assert.match(html,/&lt;img src=x onerror=alert\(1\)&gt;/);
 assert.ok(!html.includes("<img")&&!html.includes("<script")&&!html.includes(token)&&!html.includes(storedR.access_token)&&!html.includes(lead.email));
 const protectiveHeaders=res=>{
  assert.match(res.headers.get('cache-control')||'',/no-store/);
  assert.equal(res.headers.get('referrer-policy'),'no-referrer');
  assert.match(res.headers.get('x-robots-tag')||'',/noindex/);
  assert.match(res.headers.get('content-security-policy')||'',/default-src 'none'/);
 };
 protectiveHeaders(page);
 // Authenticated content is buffered in the route handler; denied links must return HTTP 404 before rendering.
 const deniedPage=async(slug,bearer)=>{
  const res=await client()("/portal/"+slug+"/m/"+bearer);
  assert.equal(res.status,404,"Unexpected portal denial HTTP status");
  protectiveHeaders(res);
  const body=await res.text();
  assert.match(body,/<main[^>]*data-uoc-portal-denied="true"/,"Missing portal denial UI");
  assert.match(body,/This message link is unavailable/);
  assert.match(body,/<meta[^>]*name="robots"[^>]*content="[^"]*noindex/);
  for(const secret of [msg.subject,"Synthetic private message",wrong.subject,lead.email,storedR.access_token]){
   assert.ok(!body.includes(secret),"Protected message or recipient material leaked in denied response");
  }
  assert.ok(!body.includes(bearer)&&!body.includes("<script")&&!body.includes("<img"));
 };
 await deniedPage(q.portal_slug,token);
 await deniedPage(p.portal_slug,storedR.access_token);
 await db.crm_Portal_Recipient.update({where:{id:rid},data:{token_expires_at:new Date(Date.now()-60000)}});
 await deniedPage(p.portal_slug,token);

 await expect(admin.req,notify,'POST',{portalId:p.id,messageId:wrong.id,recipientIds:[rid]},404);
 await expect(admin.req,notify,'POST',{portalId:p.id,messageId:m.id,recipientIds:[rid]},409);
 const link=await db.crm_Portal_Message_Recipient.findUnique({where:{message_recipient:{message:m.id,recipient:rid}}});assert.equal(link.sms_sent,false);
 const rotated=await(await expect(admin.req,rec,'POST',{portalId:p.id,rotateRecipientId:rid},200)).json();
 assert.equal(await publicMessage(p.portal_slug,token),null);await deniedPage(p.portal_slug,token);assert.equal((await publicMessage(p.portal_slug,rotated.issued[0].token)).message.id,m.id);const renewed=await expect(client(),"/portal/"+p.portal_slug+"/m/"+rotated.issued[0].token,"GET",null,200);protectiveHeaders(renewed);assert.match(await renewed.text(),/Synthetic private message/);
 await expect(foreign.req,rec+'?recipientId='+rid,'DELETE',null,404);
 await expect(admin.req,rec+'?recipientId='+rid,'DELETE',null,200);
 assert.equal(await publicMessage(p.portal_slug,rotated.issued[0].token),null);await deniedPage(p.portal_slug,rotated.issued[0].token);
 assert.equal(await db.crm_Portal_Message_Recipient.count({where:{recipient:rid}}),2);
 console.log('Portals: email-only and legacy token denied, scoped case invitations/expiry/rotation/revoke, contact-only case and public-comment access, verified message recipient, hashed bearer/rotation, corrupt foreign message filtered, transactional SMS blocked and retained history passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
