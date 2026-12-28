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
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const a=await db.team.create({data:{name:"Public services A",slug:"public-svc-a-"+suffix(),subscription_plan:"STARTER"}}),b=await db.team.create({data:{name:"Public services B",slug:"public-svc-b-"+suffix(),subscription_plan:"STARTER"}});
 const [admin,platform,foreign]=await Promise.all([fixture(a.id,"ADMIN"),fixture(a.id,"PLATFORM_ADMIN"),fixture(b.id,"ADMIN")]);
 const anon=client(),origin={origin:base};
 const {injectLatentMetadata,verifyLatentMetadata,provenanceAvailable}=require("../../lib/ai-provenance.ts");
 const orig=Buffer.from("Synthetic content only"),signed=injectLatentMetadata(orig,"synthetic","v1"),modified=Buffer.from(signed);modified[0]^=1;
 assert.equal(verifyLatentMetadata(signed).isBasaltGenerated,true);assert.equal(verifyLatentMetadata(modified).isBasaltGenerated,false);
 const oldKey=process.env.UOC_PROVENANCE_KEYS;delete process.env.UOC_PROVENANCE_KEYS;assert.equal(provenanceAvailable(),false);assert.throws(()=>injectLatentMetadata(orig,"synthetic","v1"));process.env.UOC_PROVENANCE_KEYS=oldKey;
 function upload(path,buffer,extra={}){const body=new FormData();body.append("file",new Blob([buffer]),"synthetic.bin");for(const [k,v] of Object.entries(extra))body.append(k,v);return anon(path,{method:"POST",body});}
 let r=await upload("/api/verify",signed);assert.equal(r.status,200,await r.clone().text());assert.equal((await r.json()).verified,true);
 r=await upload("/api/verify",modified);assert.equal(r.status,404);
 const metadata=Buffer.from(JSON.stringify({provider:"BasaltHQ",model:"fake"})),legacy=Buffer.concat([orig,Buffer.from("BASALT_AI_SIG_V1"),createHmac("sha256","basalt_dev_provenance_secret_2026").update(metadata).digest(),metadata]);assert.equal((await upload("/api/verify",legacy)).status,404);
 assert.equal((await upload("/api/verify",Buffer.alloc(4*1024*1024+16384))).status,413);
 const inquiry=email(),support="/api/support/create",enterprise="/api/contact/enterprise";
 await expect(anon,support,"POST",{name:"Synthetic",email:inquiry,message:"<script>bad</script>"},400);
 await expect(anon,support,"POST",{name:"Synthetic",email:inquiry,message:"Valid support",source:"SUPPORT",status:"JIRA_CREATED"},400);
 await expect(anon,support,"POST",{name:"Synthetic",email:inquiry,message:"Valid support",source:"SUPPORT"},403,{origin:"https://untrusted.example.invalid"});
 const accepted=(await(await expect(anon,support,"POST",{name:"Synthetic",email:inquiry,message:"Valid support",source:"SUPPORT"},202)).json());assert.deepEqual(accepted,{received:true,review:"queued"});
 const ticket=await db.supportTicket.findFirst({where:{email:inquiry}});assert.equal(ticket.status,"NEW");
 const ent=email();await expect(anon,enterprise,"POST",{name:"Synthetic enterprise",email:ent,company:"Example",interest:["CRM"],comments:"Review me"},202);
 assert.equal((await db.supportTicket.findFirst({where:{email:ent}})).source,"ENTERPRISE");
 await expect(anon,"/api/cms/support","GET",null,401);await expect(admin.req,"/api/cms/support","GET",null,403);
 const inbox=await(await expect(platform.req,"/api/cms/support?limit=100","GET",null,200)).json();assert.ok(inbox.some(x=>x.id===ticket.id));
 await expect(admin.req,"/api/cms/support/jira","POST",{ticketId:ticket.id},403,origin);
 await expect(platform.req,"/api/cms/support/jira","POST",{ticketId:ticket.id},409,origin);assert.equal((await db.supportTicket.findUnique({where:{id:ticket.id}})).status,"NEW");
 const {captchaProof}=require("../../lib/public-intake-boundary.ts");
 process.env.NEXT_PUBLIC_CLOUDFLARE_TURNSTILE_SITE_KEY="synthetic";process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY="synthetic";await assert.rejects(()=>captchaProof("synthetic","support",async()=>Response.json({success:true,hostname:"wrong.invalid",action:"support",challenge_ts:new Date().toISOString()})),e=>e.status===400);
 await captchaProof("synthetic","support",async(url,opts)=>{assert.equal(url,"https://challenges.cloudflare.com/turnstile/v0/siteverify");assert.equal(opts.redirect,"error");return Response.json({success:true,hostname:"127.0.0.1",action:"support",challenge_ts:new Date().toISOString()});});
 delete process.env.NEXT_PUBLIC_CLOUDFLARE_TURNSTILE_SITE_KEY;delete process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY;
 const remote="/api/crm/contacts/create-from-remote",em=email(),contact={name:"Remote",surname:"Synthetic",email:em,phone:"+17875550123",company:"Example",message:"Review",tag:"known"};
 await expect(anon,remote,"POST",contact,401,{"BASALT_TOKEN":"synthetic"});
 const raw="sk_live_"+randomBytes(16).toString("hex");await db.crm_ApiKeys.create({data:{tenant_id:a.id,created_by:admin.user.id,name:"Remote key",key_prefix:raw.slice(0,12),key_hash:await bcrypt.hash(raw,10)}});
 const auth={authorization:"Bearer "+raw};await expect(foreign.req,remote,"POST",contact,401,auth);
 await expect(anon,remote,"POST",{...contact,team_id:b.id},400,auth);await expect(anon,remote,"POST",{...contact,tag:"leadId:"+suffix()},400,auth);
 await expect(anon,remote,"POST",contact,201,auth);await expect(anon,remote,"POST",contact,200,auth);
 const cr=await db.crm_Contacts.findFirst({where:{email:em}});assert.equal(cr.team_id,a.id);assert.equal(cr.opt_out,true);assert.equal(cr.assigned_to,admin.user.id);
 const convert="/api/transform/convert";
 const sharp=require("sharp"),png=await sharp({create:{width:3,height:3,channels:3,background:"red"}}).png().toBuffer();
 r=await upload(convert,png,{from:"PNG",to:"WEBP"});assert.equal(r.status,200,await r.clone().text());assert.equal((await sharp(Buffer.from(await r.arrayBuffer())).metadata()).format,"webp");
 assert.equal((await upload(convert,png,{from:"JPG",to:"PNG"})).status,400);
 assert.equal((await upload(convert,Buffer.from("<svg/>"),{from:"SVG",to:"PNG"})).status,409);
 r=await upload(convert,Buffer.from('[{"label":"=1+1"}]'),{from:"JSON",to:"CSV"});assert.equal(r.status,200);assert.match(await r.text(),/'=1\+1/);
 assert.equal((await upload(convert,Buffer.from("a,a\n1,2"),{from:"CSV",to:"JSON"})).status,400);
 console.log("Public services: content-bound provenance and tamper rejection, queued inquiries protected platform inbox, no fake Jira, key-scoped remote contact and bounded conversion passed.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await db.$disconnect();await prismadb.$disconnect()});
