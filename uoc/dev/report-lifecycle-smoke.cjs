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
const {confirmKey}=require('../../lib/v1-boundary.ts');


const {scheduleTick,reportSlot}=require('../../lib/report-boundary.ts');
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:"Report scope A",slug:"report-a-"+suffix(),subscription_plan:"STARTER"}}),b=await db.team.create({data:{name:"Report scope B",slug:"report-b-"+suffix(),subscription_plan:"STARTER"}});
 const [owner,peer,admin,foreign]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id,"ADMIN"),fixture(b.id,"ADMIN")]);
 const root="/api/reports/saved",schedule="/api/reports/scheduled",origin={origin:base},cron={authorization:"Bearer "+process.env.CRON_SECRET};
 const q="Report "+suffix(),account=await db.crm_Accounts.create({data:{v:0,name:q+" own",team_id:a.id,assigned_to:owner.user.id}});
 const peerAccount=await db.crm_Accounts.create({data:{v:0,name:q+" peer",team_id:a.id,assigned_to:peer.user.id}});
 const foreignAccount=await db.crm_Accounts.create({data:{v:0,name:q+" foreign",team_id:b.id,assigned_to:foreign.user.id}});
 const stage=await db.crm_Opportunities_Sales_Stages.create({data:{v:0,name:"Closed Won",probability:100}});
 await db.crm_Opportunities.create({data:{name:q+" won",team_id:a.id,assigned_to:owner.user.id,account:account.id,sales_stage:stage.id,status:"CLOSED",currency:"USD",expected_revenue:120}});
 await db.crm_Opportunities.create({data:{name:q+" peer won",team_id:a.id,assigned_to:peer.user.id,account:peerAccount.id,sales_stage:stage.id,status:"CLOSED",currency:"USD",expected_revenue:900}});
 await db.crm_Opportunities.create({data:{name:q+" corrupt",team_id:a.id,assigned_to:owner.user.id,account:foreignAccount.id,sales_stage:stage.id,status:"CLOSED",currency:"USD",expected_revenue:500}});
 const config={kind:"visual",title:"Private report",objectType:"accounts",fields:["name"],filters:[{field:"name",operator:"contains",value:q}],chartType:"table",content:"STALE-SNAPSHOT-SECRET"};
 await expect(client(),root,"GET",null,401);await expect(owner.req,root,"POST",config,403,{origin:"https://evil.invalid"});
 await expect(owner.req,root,"POST",{...config,fields:["bank_account"]},400,origin);
 const id=(await(await expect(owner.req,root,"POST",config,201,origin)).json()).reportId;
 const created=await db.savedReport.findUnique({where:{id}});assert.equal(created.teamId,a.id);assert.equal(created.userId,owner.user.id);assert.ok(!created.content.includes("STALE-SNAPSHOT-SECRET"));
 await expect(peer.req,root+"/"+id,"GET",null,404);await expect(admin.req,root+"/"+id,"GET",null,404);await expect(foreign.req,root+"/"+id,"GET",null,404);
 const preview=(await(await expect(owner.req,root+"/"+id+"/preview","GET",null,200)).json()).data;assert.deepEqual(preview,[{id:account.id,name:q+" own"}]);
 const legacy=await db.savedReport.create({data:{userId:owner.user.id,teamId:a.id,title:"Legacy",content:"LEGACY SECRET",schedule_enabled:true,schedule_recipients:["outside@example.invalid"],schedule_cron:"0 9 * * 1",schedule_timezone:"UTC"}});
 const legacyDetail=(await(await expect(owner.req,root+"/"+legacy.id,"GET",null,200)).json()).report;assert.ok(!JSON.stringify(legacyDetail).includes("LEGACY SECRET"));assert.deepEqual(legacyDetail.schedule_recipients,[]);
 const oldForeign=await db.savedReport.create({data:{userId:owner.user.id,teamId:b.id,title:"Cross tenant old",content:"FOREIGN SECRET"}});
 await expect(owner.req,root+"/"+oldForeign.id,"GET",null,404);
 const note=(await(await expect(owner.req,root,"POST",{title:"Private note",content:"Local notes",filters:{model:"users",password:true}},201,origin)).json()).report;assert.equal(note.type,"USER_NOTE");assert.equal(note.filters,null);
 const sch={reportId:id,schedule_enabled:true,schedule_cron:"0 9 * * 1",schedule_timezone:"America/Puerto_Rico",schedule_recipients:[],schedule_format:"HTML"};
 await expect(peer.req,schedule,"POST",sch,404,origin);
 await expect(owner.req,schedule,"POST",{...sch,schedule_recipients:["outside@example.invalid"]},409,origin);
 await expect(owner.req,schedule,"POST",{...sch,schedule_cron:"*/1 * * * *"},400,origin);
 await expect(owner.req,schedule,"POST",{...sch,schedule_timezone:"No/Such/Zone"},400,origin);
 await expect(owner.req,schedule,"POST",{...sch,reportId:legacy.id},409,origin);
 await expect(owner.req,schedule,"POST",{...sch,reportId:note.id},409,origin);
 const configured=(await(await expect(owner.req,schedule,"POST",sch,202,origin)).json());assert.equal(configured.delivery,"REVIEW_ONLY");assert.equal(configured.schedule_enabled,false);
 const report=await db.savedReport.findUnique({where:{id}});assert.equal(report.uocReviewEnabled,true);assert.deepEqual(report.schedule_recipients,[]);
 const due=new Date("2026-12-28T13:00:00Z");assert.equal(reportSlot(sch.schedule_cron,sch.schedule_timezone,due),"2026-12-28-09-00");
 await expect(client(),"/api/reports/scheduler/tick","POST",{},401);
 const tick=await scheduleTick(due);assert.equal(tick.sent,0);assert.equal(tick.queued,1);
 assert.equal((await scheduleTick(due)).queued,0);
 assert.equal(await db.uocReportReview.count({where:{reportId:id}}),1);
 assert.equal((await db.savedReport.findUnique({where:{id}})).schedule_last_sent??null,null);
 const httpTick=(await(await expect(client(),"/api/reports/scheduler/tick","POST",{},200,cron)).json());assert.equal(httpTick.sent,0);
 await expect(peer.req,root+"/"+id+"/reviews","GET",null,404);
 assert.equal((await(await expect(owner.req,root+"/"+id+"/reviews","GET",null,200)).json()).reviews.length,1);
 const clv=(await(await expect(owner.req,"/api/reports/analytics/clv?limit=10","GET",null,200)).json());assert.deepEqual(clv.accounts.map(x=>x.id),[account.id]);assert.equal(clv.aggregate.totalLifetimeValue,120);
 const cohort=(await(await expect(owner.req,"/api/reports/analytics/cohort?months=12&metric=revenue","GET",null,200)).json());assert.equal(cohort.totalAccounts,1);
 await expect(owner.req,"/api/reports/analytics/clv?limit=99999","GET",null,400);
 await expect(owner.req,"/api/reports/analytics/cohort?metric=bogus","GET",null,400);
 await db.crm_Accounts.update({where:{id:account.id},data:{assigned_to:peer.user.id}});
 assert.deepEqual((await(await expect(owner.req,root+"/"+id+"/preview","GET",null,200)).json()).data,[]);
 await expect(owner.req,root+"/"+id,"DELETE",null,200,origin);await expect(owner.req,root+"/"+id,"GET",null,404);
 assert.ok((await db.savedReport.findUnique({where:{id}})).uocArchivedAt);assert.equal(await db.uocReportReview.count({where:{reportId:id}}),1);
 assert.equal((await scheduleTick(new Date("2027-01-04T13:00:00Z"))).queued,0);
 const second=(await(await expect(owner.req,root,"POST",config,201,origin)).json()).reportId;
 await expect(owner.req,schedule,"POST",{...sch,reportId:second},202,origin);
 await db.users.update({where:{id:owner.user.id},data:{session_version:{increment:1}}});
 assert.equal((await scheduleTick(new Date("2027-01-04T13:00:00Z"))).queued,0);
 assert.equal(await db.uocReportReview.count({where:{reportId:second}}),0);
 await expect(owner.req,root,"GET",null,401);
 console.log("Report lifecycle: owner and tenant scope, live preview/no stale snapshot, schedule validation/review-only dedupe, legacy quarantine, analytics relationship scope and archive retention passed.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
