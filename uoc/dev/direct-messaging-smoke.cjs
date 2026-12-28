const assert=require('node:assert/strict');
const {PrismaClient}=require('@prisma/client');
const {createHash,randomBytes}=require('node:crypto');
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
const {resolveMailboxActor}=require('../../lib/mailbox-sync.ts');
const {parseDirectEmail,deliverDirectEmail}=require('../../lib/direct-email.ts');
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:'Message A',slug:'message-a-'+suffix()}}),b=await db.team.create({data:{name:'Message B',slug:'message-b-'+suffix()}});
 const [owner,peer,third,foreign,viewer]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id),fixture(b.id),fixture(a.id,'VIEWER')]);
 const actor=await resolveMailboxActor(owner.user.id);assert.ok(actor);
 const lead=(user,team,extra={})=>db.crm_Leads.create({data:{lastName:'Synthetic message',email:email(),assigned_to:user,team_id:team,...extra}});
 const [own,peerLead,foreignLead,opted]=await Promise.all([lead(owner.user.id,a.id),lead(peer.user.id,a.id),lead(foreign.user.id,b.id),lead(owner.user.id,a.id,{opt_out:true})]);
 await db.crm_Contacts.create({data:{last_name:'Foreign suppression',email:own.email,team_id:b.id,email_unsubscribed:true}});
 const body={to:own.email,subject:'Synthetic direct email',text:'No real send',leadId:own.id};
 const direct='/api/email/send',messages='/api/messages';
 await expect(client(),direct,'POST',body,401);
 await expect(viewer.req,direct,'POST',body,401);
 await expect(owner.req,direct,'POST',body,403,{'sec-fetch-site':'cross-site'});
 for(const newData of [{leadId:foreignLead.id,to:foreignLead.email},{leadId:peerLead.id,to:peerLead.email},{to:email()},{leadId:null,to:email()}]){
  await expect(owner.req,direct,'POST',{...body,...newData},403);
 }
 for(const newData of [{trackClicks:true},{trackOpens:true},{test:true},{from:email()},{cc:email()}])
  await expect(owner.req,direct,'POST',{...body,...newData},409);
 await expect(owner.req,direct,'POST',{...body,to:own.email+'\r\nBcc:'+email()},400);
 await expect(owner.req,direct,'POST',{...body,leadId:opted.id,to:opted.email},409);
 let sends=0;
 const deps={quota:async()=>true,record:async()=>{},transport:async(a,r)=>{assert.equal(a.teamId,actor.teamId);assert.equal(r.to,own.email);sends++;return 'synthetic-direct-'+suffix()}};
 const parsed=parseDirectEmail(body);
 const race=await Promise.all([deliverDirectEmail(actor,parsed,deps),deliverDirectEmail(actor,parsed,deps)]);
 assert.ok(race.some(r=>r.status==='sent'));assert.equal(sends,1);
 assert.equal((await deliverDirectEmail(actor,parsed,deps)).replayed,true);assert.equal(sends,1);
 const found=await db.directEmailAttempt.findFirst({where:{teamId:a.id,leadId:own.id}});assert.equal(found.status,'SENT');assert.match(found.messageId,/^synthetic-direct-/);
 assert.equal(await db.crm_Lead_Activities.count({where:{lead:own.id,type:'EMAIL',direction:'OUTBOUND'}}),1);
 const uncertain=parseDirectEmail({...body,subject:'Uncertain'});let attempted=0;
 const ambiguous={...deps,transport:async()=>{attempted++;return null}};
 assert.equal((await deliverDirectEmail(actor,uncertain,ambiguous)).status,'review');
 assert.equal((await deliverDirectEmail(actor,uncertain,ambiguous)).status,'review');assert.equal(attempted,1);
 assert.equal(await db.directEmailAttempt.count({where:{teamId:a.id,status:'REVIEW_REQUIRED'}}),1);
 // Local suppression before any provider attempt even if another tenant has same address.
 await db.crm_Contacts.create({data:{last_name:'Local suppression',email:own.email,team_id:a.id,opt_out:true}});
 await expect(owner.req,direct,'POST',{...body,subject:'Suppressed'},409);
 // Internal drafts are private until explicitly sent.
 const internal={recipient_ids:[peer.user.id],subject:'Synthetic internal',body_text:'Private team message'};
 await expect(client(),messages,'POST',internal,401);
 await expect(viewer.req,messages,'POST',internal,401);
 await expect(owner.req,messages,'POST',{...internal,recipient_ids:[foreign.user.id]},403);
 await expect(owner.req,messages,'POST',{...internal,recipient_ids:[foreign.user.email]},403);
 await expect(owner.req,messages,'POST',{...internal,send_email:true},409);
 await expect(owner.req,messages,'POST',{...internal,status:'ARCHIVED'},400);
 await expect(owner.req,messages,'POST',internal,403,{'sec-fetch-site':'cross-site'});
 let r=await expect(owner.req,messages,'POST',{...internal,status:'DRAFT',body_html:'<p>Safe</p><script>unsafe()</script>'},200);
 const draft=await r.json(),path=messages+'/'+draft.id;
 assert.ok(!draft.body_html.includes('<script'));
 const peerDraft=await(await expect(peer.req,messages,'GET',null,200)).json();assert.ok(!peerDraft.some(m=>m.id===draft.id));
 assert.equal((await(await expect(peer.req,messages+'/unread','GET',null,200)).json()).count,0);
 await expect(peer.req,path,'PATCH',{action:'update_draft',status:'SENT'},404);
 await expect(owner.req,path,'PATCH',{action:'update_draft',recipient_ids:[foreign.user.id],status:'SENT'},403);
 assert.equal((await db.internalMessage.findUnique({where:{id:draft.id}})).status,'DRAFT');
 await expect(owner.req,path,'PATCH',{action:'update_draft',recipient_ids:[peer.user.id],status:'SENT'},200);
 const peerSent=await(await expect(peer.req,messages,'GET',null,200)).json();assert.ok(peerSent.some(m=>m.id===draft.id));
 assert.equal((await(await expect(peer.req,messages+'/unread','GET',null,200)).json()).count,1);
 await expect(owner.req,path,'PATCH',{action:'update_draft',status:'SENT',recipient_ids:[third.user.id]},409);
 await expect(foreign.req,path,'PATCH',{is_read:true},404);
 await expect(third.req,messages,'POST',{...internal,parent_id:draft.id},404);
 await expect(peer.req,messages,'POST',{...internal,recipient_ids:[third.user.id],parent_id:draft.id},403);
 await expect(peer.req,messages,'POST',{...internal,recipient_ids:[owner.user.id],parent_id:draft.id},200);
 await expect(peer.req,path,'PATCH',{is_read:true},200);
 assert.equal((await(await expect(peer.req,messages+'/unread','GET',null,200)).json()).count,0);
 await expect(owner.req,path,'DELETE',null,200);
 assert.equal(await db.internalMessage.count({where:{id:draft.id}}),1);
 assert.ok((await(await expect(peer.req,messages,'GET',null,200)).json()).some(m=>m.id===draft.id));
 assert.ok(!(await(await expect(owner.req,messages,'GET',null,200)).json()).some(m=>m.id===draft.id));
 await expect(peer.req,path,'DELETE',null,200);
 assert.ok(!(await(await expect(peer.req,messages,'GET',null,200)).json()).some(m=>m.id===draft.id));
 assert.equal(await db.internalMessageRecipient.count({where:{message_id:draft.id,recipient_id:peer.user.id}}),1);
 // Tracking: legacy arbitrary redirect and unconfirmed tokens cannot alter records.
 const campaign=await db.crm_Outreach_Campaigns.create({data:{name:'Synthetic open',team_id:a.id,user:owner.user.id,status:'ACTIVE'}});
 const token=suffix(),item=await db.crm_Outreach_Items.create({data:{campaign:campaign.id,lead:own.id,channel:'EMAIL',status:'SENT',tracking_token:token,message_id:'synthetic-receipt'}});
 const click=await fetch(base+'/api/email/track/click?token='+token+'&url=https%3A%2F%2Fexample.invalid',{redirect:'manual'});assert.equal(click.status,410);assert.equal(click.headers.get('location'),null);
 assert.equal((await fetch(base+'/api/email/track/open?token='+token)).status,200);
 assert.equal((await db.crm_Outreach_Items.findUnique({where:{id:item.id}})).openedAt,null);
 await db.outboundDeliveryAttempt.create({data:{key:item.id+':0',teamId:a.id,userId:owner.user.id,campaignId:campaign.id,itemId:item.id,recipientHash:'synthetic',sequence:0,status:'SENT',messageId:'synthetic-receipt'}});
 await Promise.all([fetch(base+'/api/email/track/open?token='+token),fetch(base+'/api/outreach/open/'+token+'.png')]);
 assert.ok((await db.crm_Outreach_Items.findUnique({where:{id:item.id}})).openedAt);
 assert.equal((await db.crm_Outreach_Campaigns.findUnique({where:{id:campaign.id}})).emails_opened,1);
 const foreignToken=suffix(),foreignItem=await db.crm_Outreach_Items.create({data:{campaign:campaign.id,lead:foreignLead.id,channel:'EMAIL',status:'SENT',tracking_token:foreignToken,message_id:'foreign-link'}});
 await db.outboundDeliveryAttempt.create({data:{key:foreignItem.id+':0',teamId:a.id,userId:owner.user.id,campaignId:campaign.id,itemId:foreignItem.id,recipientHash:'synthetic',sequence:0,status:'SENT',messageId:'foreign-link'}});
 await fetch(base+'/api/email/track/open?token='+foreignToken);
 assert.equal((await db.crm_Outreach_Items.findUnique({where:{id:foreignItem.id}})).openedAt,null);
 await db.users.update({where:{id:owner.user.id},data:{session_version:{increment:1}}});
 await expect(owner.req,messages,'POST',internal,401);
 console.log('Direct messaging: actual HTTP authorization, recipient and suppression, one-use confirmed direct delivery/uncertain receipt, private drafts and immutable sent audience, scoped read/hide, retained history, verified pixel replay and unsafe redirect denial passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
