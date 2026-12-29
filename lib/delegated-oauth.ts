import {createHash,randomBytes,timingSafeEqual} from "node:crypto";
import {prismadb} from "@/lib/prisma";
import {CampaignError,problem,confirmActor,type DB} from "@/lib/campaign-policy";
import {mailboxBrowserActor,mailboxOrigin} from "@/lib/mailbox-connection";
import {resolveMailboxActor,type MailboxActor} from "@/lib/mailbox-sync";
import {isObjectId,leadScope} from "@/lib/tenant-policy";
import {plain} from "@/lib/brand-boundary";
import {securityRate} from "@/lib/password-reset";
import {projectAccess} from "@/lib/project-document-policy";
const SCOPE="leads:read", TTL=5*60*1000, ACCESS=15*60*1000;
const opaque=()=>randomBytes(32).toString("base64url"),hash=(v:string)=>createHash("sha256").update(v).digest("hex");
const validOpaque=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{43}$/.test(v);
const equal=(a:string,b:string)=>a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex, nofollow"};
export const oauthReply=(data:unknown,status=200)=>Response.json(data,{status,headers});
export const oauthError=(e:unknown)=>e instanceof CampaignError?oauthReply({error:e.status===401?"unauthorized":e.status===403?"access_denied":e.status===409?"unsupported_scope":e.status===400?"invalid_request":e.status===429?"rate_limited":"unavailable"},e.status):oauthReply({error:"temporarily_unavailable"},503);
export async function oauthBody(req:Request){
 const mime=(req.headers.get("content-type")||"").split(";")[0];let size=0;const parts:Uint8Array[]=[];const reader=req.body?.getReader();if(!reader)return problem(400,"Missing body");
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>8192){await reader.cancel();return problem(400,"Too large");}parts.push(value);}}finally{reader.releaseLock();}
 const raw=Buffer.concat(parts).toString("utf8");
 try{if(mime==="application/json"){const v=JSON.parse(raw);if(v&&typeof v==="object"&&!Array.isArray(v))return v as Record<string,unknown>;}
 if(mime==="application/x-www-form-urlencoded"){const p=new URLSearchParams(raw),keys=Array.from(p.keys());if(new Set(keys).size===keys.length)return Object.fromEntries(Array.from(p.entries()));}}catch{}
 return problem(400,"Invalid body");
}
export function clientConfig(clientId:unknown){
 if(typeof clientId!=="string"||!(/^[A-Za-z0-9_-]{3,128}$/.test(clientId)))return problem(400,"Invalid client");
 let all:unknown;try{all=JSON.parse(process.env.UOC_DELEGATED_CLIENTS||"{}")}catch{return problem(503,"Client configuration unavailable");}
 if(!all||typeof all!=="object"||Array.isArray(all)||!Object.hasOwn(all,clientId))return problem(400,"Unregistered client");
 const c=(all as Record<string,any>)[clientId];if(!c||!isObjectId(c.teamId)||typeof c.name!=="string"||!plain(c.name,128)||typeof c.redirectUri!=="string"||c.redirectUri.length>512||c.scope!==SCOPE)return problem(503,"Invalid client configuration");
 let url:URL;try{url=new URL(c.redirectUri)}catch{return problem(503,"Invalid callback");}
 if(url.protocol!=="https:"||url.username||url.password||url.hash||url.search||url.toString()!==c.redirectUri||url.pathname==="/")return problem(503,"Invalid callback");
 return {clientId,teamId:c.teamId as string,name:c.name as string,redirectUri:c.redirectUri as string,namespace:hash(JSON.stringify([clientId,c.teamId,c.redirectUri,c.scope,c.name]))};
}
export const challenge=(verifier:string)=>createHash("sha256").update(verifier).digest("base64url");
function exactParams(p:URLSearchParams){const keys=Array.from(p.keys());if(new Set(keys).size!==keys.length)return problem(400,"Duplicate parameter");}
async function actor(req?:Request,write=false){
 const a=await mailboxBrowserActor();if(!a)return problem(401,"Sign in required");
 if(write&&(!req||req.headers.get("origin")!==mailboxOrigin()||req.headers.get("sec-fetch-site")==="cross-site"))return problem(403,"Origin denied");
 return a;
}
function same(a:MailboxActor,r:{teamId:string;userId:string;sessionVersion:number;adminScope:boolean}){return a.userId===r.userId&&a.teamId===r.teamId&&a.version===r.sessionVersion&&a.isAdmin===r.adminScope;}
async function current(db:DB,r:{teamId:string;userId:string;sessionVersion:number;adminScope:boolean}){
 const a=await resolveMailboxActor(r.userId,db);if(!a||!same(a,r))return problem(401,"Authorization changed");return a;
}
export async function beginGrant(req:Request){
 const p=new URL(req.url).searchParams;exactParams(p);
 const c=clientConfig(p.get("client_id")),state=p.get("state"),pkce=p.get("code_challenge");
 if(p.get("response_type")!=="code"||p.get("redirect_uri")!==c.redirectUri||p.get("code_challenge_method")!=="S256"||!validOpaque(pkce)||!state||!(/^[A-Za-z0-9_-]{16,256}$/.test(state))||p.has("json"))return problem(400,"Invalid request");
 if(p.get("scope")!==SCOPE)return problem(409,"Scope not supported");
 const a=await actor();if(a.teamId!==c.teamId)return problem(403,"Client not assigned to this tenant");
 if(!await securityRate("delegated-consent",a.userId+":"+c.clientId,20))return problem(429,"Rate limited");
 const intent=opaque(),data={intentHash:hash(intent),teamId:a.teamId,sessionVersion:a.version,adminScope:a.isAdmin,namespace:c.namespace,redirectUri:c.redirectUri,state,scope:SCOPE,codeChallenge:pkce,expiresAt:new Date(Date.now()+TTL),consumed:false};
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);await db.uocDelegatedIntent.upsert({where:{userId_clientId:{userId:a.userId,clientId:c.clientId}},create:{...data,userId:a.userId,clientId:c.clientId},update:data});});
 return new Response(null,{status:302,headers:{...headers,Location:mailboxOrigin()+"/oauth/authorize?intent="+intent}});
}
async function findIntent(db:DB,a:MailboxActor,raw:unknown){
 if(!validOpaque(raw))return problem(400,"Invalid request");
 const r=await db.uocDelegatedIntent.findFirst({where:{intentHash:hash(raw),userId:a.userId,teamId:a.teamId,sessionVersion:a.version,adminScope:a.isAdmin,consumed:false,expiresAt:{gt:new Date()}}});
 if(!r)return problem(400,"Consent unavailable");const c=clientConfig(r.clientId);
 if(c.teamId!==a.teamId||c.redirectUri!==r.redirectUri||c.namespace!==r.namespace||r.scope!==SCOPE)return problem(403,"Consent changed");
 return {r,c};
}
export async function inspectGrant(req:Request){
 const a=await actor(),{r,c}=await findIntent(prismadb,a,new URL(req.url).searchParams.get("intent"));
 await confirmActor(prismadb,a);return oauthReply({client:c.name,redirectUri:c.redirectUri,scope:r.scope,access:a.isAdmin?"Tenant leads":"Your assigned leads",expiresAt:r.expiresAt});
}
export async function approveGrant(req:Request){
 const a=await actor(req,true),b=await oauthBody(req);if(b.approve!==true||Object.keys(b).some(k=>!["approve","intent"].includes(k)))return problem(400,"Explicit approval required");
 const code="uoc_code_"+opaque();
 const callback=await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);const {r,c}=await findIntent(db,a,b.intent);
  const claimed=await db.uocDelegatedIntent.updateMany({where:{id:r.id,intentHash:r.intentHash,consumed:false,expiresAt:{gt:new Date()}},data:{consumed:true}});if(claimed.count!==1)return problem(400,"Consent used");
  await db.oauth_Authorization_Codes.create({data:{code:hash(code),userId:a.userId,teamId:a.teamId,sessionVersion:a.version,adminScope:a.isAdmin,namespace:c.namespace,clientId:c.clientId,redirectUri:c.redirectUri,scope:SCOPE,codeChallenge:r.codeChallenge,challengeMethod:"S256",expiresAt:new Date(Date.now()+TTL)}});
  await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:r.id,action:"DELEGATED_OAUTH_CONSENT"}});
  const u=new URL(c.redirectUri);u.searchParams.set("code",code);u.searchParams.set("state",r.state);return u.toString();
 });return oauthReply({redirect:callback});
}
export async function exchangeGrant(req:Request){
 const b=await oauthBody(req),c=clientConfig(b.client_id);
 if(b.grant_type!=="authorization_code"||b.redirect_uri!==c.redirectUri||typeof b.code!=="string"||!(/^uoc_code_[A-Za-z0-9_-]{43}$/.test(b.code))||typeof b.code_verifier!=="string"||!(/^[A-Za-z0-9._~-]{43,128}$/.test(b.code_verifier)))return problem(400,"Invalid grant");
 const digest=hash(b.code);if(!await securityRate("delegated-exchange",digest,8)||!await securityRate("delegated-exchange-client",c.clientId,200))return problem(429,"Rate limited");
 const pkce=challenge(b.code_verifier),token="uoc_access_"+opaque();
 try{await prismadb.$transaction(async(db:DB)=>{
  const r=await db.oauth_Authorization_Codes.findFirst({where:{code:digest,clientId:c.clientId,redirectUri:c.redirectUri,namespace:c.namespace,teamId:c.teamId,used:false,scope:SCOPE,challengeMethod:"S256",expiresAt:{gt:new Date()}}});
  if(!r||!r.teamId||r.sessionVersion==null||r.adminScope==null||!equal(r.codeChallenge,pkce))return problem(400,"Invalid grant");
  const a=await current(db,{...r,teamId:r.teamId,sessionVersion:r.sessionVersion,adminScope:r.adminScope});
  const claimed=await db.oauth_Authorization_Codes.updateMany({where:{id:r.id,code:digest,used:false,expiresAt:{gt:new Date()}},data:{used:true}});if(claimed.count!==1)return problem(400,"Invalid grant");
  const t=await db.uocDelegatedAccess.create({data:{tokenHash:hash(token),userId:a.userId,teamId:a.teamId,sessionVersion:a.version,adminScope:a.isAdmin,clientId:c.clientId,namespace:c.namespace,scope:SCOPE,expiresAt:new Date(Date.now()+ACCESS)}});
  await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:t.id,action:"DELEGATED_OAUTH_ISSUED"}});
 });}catch(e){if((e as {code?:string}).code==="P2034")return problem(400,"Invalid grant");throw e;}
 return oauthReply({access_token:token,token_type:"Bearer",expires_in:ACCESS/1000,scope:SCOPE});
}
export async function delegatedPrincipal(req:Request){
 if(req.headers.get("cookie"))return problem(401,"Mixed credentials denied");
 const raw=req.headers.get("authorization")?.match(/^Bearer (uoc_access_[A-Za-z0-9_-]{43})$/)?.[1];if(!raw)return problem(401,"Unauthorized");
 const row=await prismadb.uocDelegatedAccess.findFirst({where:{tokenHash:hash(raw),revoked:false,scope:SCOPE,expiresAt:{gt:new Date()}}});
 if(!row)return problem(401,"Unauthorized");
 const c=clientConfig(row.clientId);if(c.namespace!==row.namespace||c.teamId!==row.teamId)return problem(401,"Client changed");
 return {a:await current(prismadb,row),row};
}
export async function delegatedLeads(req:Request){
 const {a,row}=await delegatedPrincipal(req);if(!await securityRate("delegated-lead-read",row.id,120,60000))return problem(429,"Rate limited");const p=new URL(req.url).searchParams;
 const limit=Number(p.get("limit")??25),page=Number(p.get("page")??1);if(!Number.isInteger(limit)||limit<1||limit>100||!Number.isInteger(page)||page<1||page>1000)return problem(400,"Invalid pagination");
 const rows=await prismadb.crm_Leads.findMany({where:leadScope(a),skip:(page-1)*limit,take:limit,orderBy:{id:"asc"},select:{id:true,firstName:true,lastName:true,company:true,jobTitle:true,status:true,accountsIDs:true,assigned_to:true,project:true}});
 const out=[];for(const l of rows){
  if(l.accountsIDs&&!await prismadb.crm_Accounts.findFirst({where:{id:l.accountsIDs,team_id:a.teamId},select:{id:true}}))continue;
  if(l.assigned_to&&!await prismadb.users.findFirst({where:{id:l.assigned_to,team_id:a.teamId,userStatus:"ACTIVE"},select:{id:true}}))continue;
  try{if(l.project)await projectAccess(prismadb,a,l.project);}catch{continue;}
  out.push({id:l.id,firstName:plain(l.firstName,512),lastName:plain(l.lastName,512),company:plain(l.company,512),jobTitle:plain(l.jobTitle,512),status:plain(l.status,128)});
 }
 const again=await delegatedPrincipal(req);if(again.row.id!==row.id)return problem(401,"Authorization changed");
 return oauthReply({data:out,page,limit});
}
export async function revokeGrant(req:Request){
 const a=await actor(req,true),b=await oauthBody(req),c=clientConfig(b.client_id);if(c.teamId!==a.teamId)return problem(403,"Client not assigned to tenant");
 await prismadb.$transaction(async(db:DB)=>{
  await confirmActor(db,a);
  await db.uocDelegatedIntent.updateMany({where:{userId:a.userId,teamId:a.teamId,clientId:c.clientId,consumed:false},data:{consumed:true}});
  await db.oauth_Authorization_Codes.updateMany({where:{userId:a.userId,teamId:a.teamId,clientId:c.clientId,used:false},data:{used:true}});
  await db.uocDelegatedAccess.updateMany({where:{userId:a.userId,teamId:a.teamId,clientId:c.clientId,revoked:false},data:{revoked:true}});
  await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:a.userId,action:"DELEGATED_OAUTH_REVOKED"}});
 });return oauthReply({revoked:true});
}
