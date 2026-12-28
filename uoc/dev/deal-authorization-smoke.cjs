const {enrolled,mfaCode}=require('./privileged-fixture.cjs');
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const { randomBytes, createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const db = new PrismaClient();
const base = 'http://127.0.0.1:3000';
const suffix = () => randomBytes(8).toString('hex');
const json = (body) => ({ method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body) });
function client() {
  const cookies = new Map();
  return async function request(path, opts = {}) {
    const headers = new Headers(opts.headers);
    headers.set('cookie', [...cookies].map(([k,v]) => k+'='+v).join('; '));
    const result = await fetch(base+path,{...opts,headers,redirect:'manual',signal:AbortSignal.timeout(120000)});
    for(const c of result.headers.getSetCookie()){const pair=c.split(';')[0];const i=pair.indexOf('=');cookies.set(pair.slice(0,i),pair.slice(i+1));}
    return result;
  };
}
async function fixture(team, role) {
  const password=suffix()+suffix();
  const user=await db.users.create({data:{email:'uoc-deal-'+suffix()+'@example.invalid',name:'Synthetic '+role,
    password:await bcrypt.hash(createHash('sha256').update(password).digest('hex'),12),userStatus:'ACTIVE',team_id:team.id,team_role:role,termsAccepted:true,...enrolled(role)}});
  const req=client();
  const csrf=await(await req('/api/auth/csrf')).json();
  const login=await req('/api/auth/callback/credentials',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({csrfToken:csrf.csrfToken,email:user.email,password,mfaCode:await mfaCode(user),callbackUrl:base+'/sign-in',json:'true'})});
  assert.ok(login.status<400);
  assert.equal((await(await req('/api/auth/session')).json()).user?.id,user.id);
  return {user,req};
}
async function main() {
  assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
  const a=await db.team.create({data:{name:'Deal A',slug:'deal-a-'+suffix()}}),b=await db.team.create({data:{name:'Deal B',slug:'deal-b-'+suffix()}});
  const [admin,member,foreign,viewer]=await Promise.all([fixture(a,'ADMIN'),fixture(a,'MEMBER'),fixture(b,'ADMIN'),fixture(a,'VIEWER')]);
  const aAccount=await db.crm_Accounts.create({data:{name:'Deal account A',v:0,team_id:a.id,email:'account-a@example.invalid'}});
  const bAccount=await db.crm_Accounts.create({data:{name:'Deal account B',v:0,team_id:b.id}});
  const opportunity=await db.crm_Opportunities.create({data:{name:'Deal opportunity A',account:aAccount.id,team_id:a.id,assigned_to:admin.user.id}});
  const foreignOpp=await db.crm_Opportunities.create({data:{name:'Deal opportunity B',account:bAccount.id,team_id:b.id,assigned_to:foreign.user.id}});
  const makeAction=(type,payload,extra={})=>db.crm_Agentic_Actions.create({data:{action_type:type,payload,status:'PROPOSED',requires_human:true,team_id:a.id,opportunity_id:opportunity.id,account_id:aAccount.id,...extra}});
  const quote=await makeAction('SEND_QUOTE',{lineItems:[{name:'Synthetic line',quantity:2,unitPrice:12.5}],totalAmount:25});
  const invoice=await makeAction('CREATE_INVOICE',{amount:13.25,description:'Synthetic draft'});
  const concurrent=await makeAction('SEND_QUOTE',{lineItems:[{name:'Concurrent synthetic line',quantity:1,unitPrice:5}]});
  const malformed=await makeAction('SEND_QUOTE',{lineItems:[{name:'Bad',quantity:1,unitPrice:-1}]});
  const broken=await makeAction('CREATE_INVOICE',{amount:10},{account_id:bAccount.id});
  const rejected=await makeAction('GENERATE_CONTRACT',{});
  const foreignAction=await makeAction('CREATE_INVOICE',{amount:20},{team_id:b.id,opportunity_id:foreignOpp.id,account_id:bAccount.id});
  const decide=(actor,actionId,decision='approve',extra={})=>actor.req('/api/agents/deal/approve',json({actionId,decision,...extra}));
  const anonymous={req:client()};
  assert.equal((await decide(anonymous,quote.id)).status,401);
  assert.equal((await decide(member,quote.id)).status,403);
  assert.equal((await decide(viewer,quote.id,'reject')).status,403);
  assert.equal((await decide(foreign,quote.id)).status,404);
  assert.equal((await decide(admin,foreignAction.id,'reject')).status,404);
  assert.equal((await decide(admin,quote.id,'approve',{modifiedPayload:{totalAmount:0}})).status,400);
  assert.equal((await decide(admin,malformed.id)).status,422);
  assert.equal((await decide(admin,broken.id)).status,404);
  assert.equal((await decide(admin,rejected.id)).status,422);
  assert.equal((await anonymous.req('/api/agents/deal/process',json({opportunityId:opportunity.id}))).status,401);
  assert.equal((await member.req('/api/agents/deal/process',json({opportunityId:opportunity.id}))).status,404);
  assert.equal((await admin.req('/api/agents/deal/process',json({opportunityId:foreignOpp.id}))).status,404);
  assert.equal((await viewer.req('/api/agents/deal/process',json({opportunityId:opportunity.id}))).status,403);
  assert.equal((await decide(admin,quote.id)).status,200);
  assert.equal((await decide(admin,quote.id)).status,409);
  assert.equal((await decide(admin,quote.id,'reject')).status,409);
  const savedQuote=await db.crm_Quotes.findUnique({where:{quoteNumber:'Q-'+quote.id},include:{items:true}});
  assert.equal(savedQuote.team_id,a.id);assert.equal(savedQuote.totalAmount,25);assert.equal(savedQuote.items.length,1);
  assert.equal((await db.crm_Agentic_Actions.findUnique({where:{id:quote.id}})).status,'EXECUTED');
  const racing=await Promise.all([decide(admin,concurrent.id),decide(admin,concurrent.id)]);
  assert.equal(racing.filter(r=>r.status===200).length,1,'Exactly one concurrent decision succeeds');
  assert.ok(racing.some(r=>r.status===409||r.status===500),'Competing decision must not succeed');
  assert.equal(await db.crm_Quotes.count({where:{quoteNumber:'Q-'+concurrent.id}}),1);
  assert.equal((await decide(admin,invoice.id)).status,200);
  const savedInvoice=await db.invoices.findFirst({where:{invoice_number:'INV-'+invoice.id}});
  assert.equal(savedInvoice.team_id,a.id);assert.equal(savedInvoice.assigned_account_id,aAccount.id);assert.equal(savedInvoice.status,'DRAFT');assert.equal(savedInvoice.partner,'Deal account A');
  assert.equal((await decide(admin,rejected.id,'reject')).status,200);
  assert.equal((await decide(admin,rejected.id,'reject')).status,409);
  for(const action of [foreignAction, malformed, broken]) assert.equal((await db.crm_Agentic_Actions.findUnique({where:{id:action.id}})).status,'PROPOSED');
  const campaignA=await db.crm_Outreach_Campaigns.create({data:{name:'Synthetic campaign A',team_id:a.id,user:admin.user.id}});
  const campaignB=await db.crm_Outreach_Campaigns.create({data:{name:'Synthetic campaign B',team_id:b.id,user:foreign.user.id}});
  assert.equal((await admin.req('/api/crm/campaigns/'+campaignB.id+'/contacts')).status,404);
  assert.equal((await member.req('/api/crm/campaigns/'+campaignA.id+'/contacts')).status,404);
  assert.equal((await admin.req('/api/crm/campaigns/'+campaignA.id+'/contacts')).status,200);
  console.log('Synthetic deal approval, replay, tenant isolation, link validation, stored quotes/invoices, and campaign tracker checks passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
