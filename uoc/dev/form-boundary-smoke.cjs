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
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:"Form A",slug:"form-a-"+suffix(),subscription_plan:"EXEMPT"}}),b=await db.team.create({data:{name:"Form B",slug:"form-b-"+suffix()}});
 const [owner,peer,admin,foreign,viewer]=await Promise.all([fixture(a.id),fixture(a.id),fixture(a.id,"ADMIN"),fixture(b.id,"ADMIN"),fixture(a.id,"VIEWER")]);
 const project=await db.boards.create({data:{v:1,title:"Form project",description:"Synthetic",team_id:a.id,user:owner.user.id}});
 const otherProject=await db.boards.create({data:{v:1,title:"Foreign project",description:"Synthetic",team_id:b.id,user:foreign.user.id}});
 const formPath="/api/forms",submit=formPath+"/submit",anon=client();
 const fields=[{name:"email",label:"Email",field_type:"EMAIL",is_required:true,lead_field_mapping:"email"},{name:"name",label:"Name",field_type:"TEXT",lead_field_mapping:"name"},{name:"agree",label:"Consent",field_type:"CONSENT",is_required:true},{name:"hidden",label:"Hidden",field_type:"HIDDEN",is_visible:false}];
 const make=async(u,extra={})=>{const r=await expect(u.req,formPath,"POST",{name:"Synthetic form",fields,...extra},200);return r.json();};
 await expect(anon,formPath,"GET",null,401);await expect(viewer.req,formPath,"GET",null,401);
 await expect(owner.req,formPath,"POST",{name:"Foreign project",fields,project_id:otherProject.id},404);
 await expect(owner.req,formPath,"POST",{name:"Webhook",fields,webhook_url:"http://127.0.0.1"},409);
 await expect(owner.req,formPath,"POST",{name:"Origin",fields},403,{"sec-fetch-site":"cross-site"});
 const f=await make(owner,{project_id:project.id,team_id:b.id,created_by:foreign.user.id});
 assert.equal(f.team_id,a.id);assert.equal(f.created_by,owner.user.id);
 const privateForm=await make(owner,{visibility:"PRIVATE"}),draftForm=await make(owner,{status:"DRAFT"}),captchaForm=await make(owner,{require_captcha:true});
 const capPath=formPath+"/public/"+captchaForm.slug;
 await db.form.update({where:{id:f.id},data:{captcha_secret_key:"legacy secret",custom_css:'{"background":"url(https://foreign.invalid)"}',webhook_url:"https://foreign.invalid",notify_emails:["secret@example.invalid"]}});
 const pub=await(await expect(anon,formPath+"/public/"+f.slug,"GET",null,200)).json();
 assert.deepEqual(pub.fields.map(x=>x.name),["email","name","agree"]);assert.ok(!JSON.stringify(pub).includes("legacy secret")&&!JSON.stringify(pub).includes("foreign.invalid")&&!JSON.stringify(pub).includes("secret@example.invalid")&&!JSON.stringify(pub).includes("lead_field_mapping"));
 for(const bad of [privateForm,draftForm])await expect(anon,formPath+"/public/"+bad.slug,"GET",null,404);
 await expect(anon,capPath,"GET",null,200);await expect(anon,submit,"POST",{form_slug:captchaForm.slug,data:{email:email(),agree:true}},409);
 await expect(anon,submit,"POST",{form_slug:privateForm.slug,data:{email:email(),agree:true}},404);
 await expect(anon,submit,"POST",{form_slug:draftForm.slug,data:{email:email(),agree:true}},404);
 const address=email();
 await expect(anon,submit,"POST",{form_slug:f.slug,data:{email:address,agree:false}},400);
 await expect(anon,submit,"POST",{form_slug:f.slug,data:{email:address,agree:true,hidden:"injected"}},400);
 await expect(anon,submit,"POST",{form_slug:f.slug,data:{email:address,agree:true,team_id:b.id}},400);
 const r=await(await expect(anon,submit,"POST",{form_slug:f.slug,data:{email:address,name:"Test Person",agree:true},team_id:b.id},200)).json();
 assert.equal(r.reviewRequired,true);assert.equal(r.success,true);assert.equal(await db.crm_Leads.count({where:{email:address}}),0);
 const sub=await db.formSubmission.findFirst({where:{form_id:f.id,team_id:a.id,extracted_email:address}});assert.ok(sub);assert.equal(sub.lead_id,null);
 assert.equal((await db.form.findUnique({where:{id:f.id}})).submission_count,1);
 const multipartAddress=email(),multipart=new FormData();
 multipart.set("form_slug",f.slug);multipart.set("email",multipartAddress);multipart.set("agree","on");
 const mp=await anon(submit,{method:"POST",body:multipart});assert.equal(mp.status,200,await mp.text());
 assert.equal(await db.formSubmission.count({where:{form_id:f.id,team_id:a.id,extracted_email:multipartAddress}}),1);
 const fileForm=new FormData();fileForm.set("form_slug",f.slug);fileForm.set("email",email());fileForm.set("agree","on");fileForm.set("file",new File(["hello"],"test.txt"));
 assert.equal((await anon(submit,{method:"POST",body:fileForm})).status,409);
 const large=await anon(submit,payload("POST",{form_slug:f.slug,data:{email:"a".repeat(70000)}}));assert.equal(large.status,413);
 // Viewer and foreign administrator denied; peer lacks project access.
 const fp=formPath+"/"+f.id,pp=formPath+"/"+privateForm.id;
 await expect(peer.req,fp,"GET",null,404);await expect(admin.req,pp,"GET",null,404);await expect(foreign.req,fp,"GET",null,404);
 await expect(owner.req,fp,"GET",null,200);await expect(peer.req,fp,"PATCH",{name:"No"},404);
 await expect(owner.req,fp,"PATCH",{webhook_url:"https://forbidden.invalid"},409);await expect(owner.req,fp,"PATCH",{name:"Reviewed name"},200);
 await expect(owner.req,fp,"DELETE",null,409);
 await expect(peer.req,fp+"/analytics","GET",null,404);await expect(foreign.req,fp+"/export","POST",{},404);
 await expect(owner.req,fp+"/analytics","GET",null,200);const exp=await expect(owner.req,fp+"/export","POST",{},200);assert.match(exp.headers.get("content-type"),/spreadsheet/);
 await expect(anon,fp+"/view","POST",{ip_address:"spoof"},200);assert.equal((await db.form.findUnique({where:{id:f.id}})).view_count,1);assert.equal((await db.formView.findFirst({where:{form_id:f.id}})).ip_address,null);
 const update=formPath+"/submissions/update",del=formPath+"/submissions/delete",convert=formPath+"/submissions/convert-to-lead",send=formPath+"/submissions/send-email";
 await expect(peer.req,update,"PATCH",{submissionId:sub.id,status:"VIEWED"},404);
 await expect(foreign.req,send,"POST",{submissionId:sub.id,to:"external@example.invalid"},404);
 await expect(owner.req,send,"POST",{submissionId:sub.id,to:"external@example.invalid"},409);
 await expect(owner.req,update,"PATCH",{submissionId:sub.id,status:"CONVERTED"},400);
 await expect(owner.req,update,"PATCH",{submissionId:sub.id,status:"VIEWED"},200);
 await expect(owner.req,del,"PATCH",{submissionId:sub.id,action:"delete"},200);await expect(owner.req,convert,"POST",{submissionId:sub.id},409);
 await expect(owner.req,del,"PATCH",{submissionId:sub.id,action:"restore"},200);
 await expect(owner.req,del+"?submissionId="+sub.id,"DELETE",null,409);
 const converted=await(await expect(owner.req,convert,"POST",{submissionId:sub.id},200)).json();
 const lead=await db.crm_Leads.findUnique({where:{id:converted.leadId}});assert.equal(lead.team_id,a.id);assert.equal(lead.assigned_to,owner.user.id);assert.equal(lead.project,project.id);assert.equal(lead.opt_out,true);assert.equal(lead.opt_in_boolean,false);assert.equal(lead.double_opt_in_boolean,false);
 assert.equal((await(await expect(owner.req,convert,"POST",{submissionId:sub.id},200)).json()).leadId,lead.id);
 assert.equal(await db.crm_Leads.count({where:{email:address}}),1);
 await expect(owner.req,del,"PATCH",{submissionId:sub.id,action:"delete"},409);
 await expect(anon,"/api/crm/leads/create-lead-from-web","POST",{email:address,lastName:"No"},410);
 await expect(anon,"/api/crm/verify-optin?token=old","GET",null,410);
 await expect(owner.req,formPath+"/enhance","POST",{},409);
 await db.users.update({where:{id:owner.user.id},data:{session_version:{increment:1}}});await expect(owner.req,fp,"GET",null,401);
 await db.team.update({where:{id:a.id},data:{status:"SUSPENDED"}});await expect(anon,formPath+"/public/"+f.slug,"GET",null,404);await expect(anon,submit,"POST",{form_slug:f.slug,data:{email:email(),agree:true}},404);
 console.log("Public form scope, bounded fields, no side effects/implicit consent, scoped management, exports, review conversion, deletion retention and legacy ingress denial.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
