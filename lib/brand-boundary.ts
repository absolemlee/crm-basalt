import {NextResponse} from "next/server";
import {parseDocument,DomUtils} from "htmlparser2";
import {Prisma,type TeamBrandIdentity} from "@prisma/client";
import {prismadb} from "@/lib/prisma";
import {browserCampaignActor,confirmActor,problem,CampaignError,type DB} from "@/lib/campaign-policy";
import {isObjectId} from "@/lib/tenant-policy";
import type {MailboxActor} from "@/lib/mailbox-sync";
const headers={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
export const reply=(data:unknown,status=200)=>NextResponse.json(data,{status,headers});
export const boundaryError=(e:unknown)=>e instanceof CampaignError?reply({message:e.message},e.status):reply({message:"Profile or brand unavailable"},503);
export const actor=browserCampaignActor;
export async function body(req:Request){
 const raw=await req.text();if(raw.length>131072)return problem(413,"Request too large");
 try{const v=JSON.parse(raw);if(v&&typeof v==="object"&&!Array.isArray(v))return v as Record<string,unknown>;}catch{}return problem(400,"Invalid request");
}
export const plain=(v:unknown,max=2000):string=>typeof v==="string"&&v.length<=max&&!/[<>\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v)?v:"";
const checked=(v:unknown,max=2000)=>{if(typeof v!=="string"||plain(v,max)!==v)return problem(400,"Invalid text");return v;};
export function safeLink(v:unknown){
 if(typeof v!=="string"||v.length>2048||/[<>"'\s]/.test(v))return "";
 try{const u=new URL(v);return u.protocol==="https:"&&!u.username&&!u.password?u.toString():"";}catch{return "";}
}
export const color=(v:unknown)=>typeof v==="string"&&/^#[a-fA-F0-9]{6}$/.test(v)?v:"";
const escape=(v:string)=>v.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
export function signature(v:unknown){
 if(typeof v!=="string"||v.length>100000)return "";
 // Extract text only, discard scripts/styles/attributes and all remote media.
 const doc=parseDocument(v);let s=DomUtils.textContent(doc);
 s=s.replace(/\u0000/g,"").slice(0,10000);
 return s.trim()?"<div>"+escape(s).replace(/\r?\n/g,"<br>")+"</div>":"";
}
export function signatureMeta(v:unknown){
 if(!v||typeof v!=="object"||Array.isArray(v))return {};
 const input=v as Record<string,unknown>,out:Record<string,string|boolean|number>={};
 for(const k of ["firstName","lastName","title","department","phone","email","companyName","tagline"])if(typeof input[k]==="string")out[k]=plain(input[k],256);
 if(safeLink(input.website))out.website=safeLink(input.website);
 for(const k of ["accentColor","textColor","backgroundColor"])if(color(input[k]))out[k]=color(input[k]);
 return out;
}
export function resources(v:unknown){
 if(!Array.isArray(v))return [];
 const out:{id:string;label:string;href:string;type:string;enabled:boolean}[]=[];
 const ids=new Set<string>();
 for(const item of v.slice(0,20)){
  if(!item||typeof item!=="object")continue;
  const id=plain(item.id,64),label=plain(item.label,128),href=safeLink(item.href);
  if(!id||!label||!href||ids.has(id))continue;ids.add(id);
  out.push({id,label,href,type:item.type==="primary"?"primary":"secondary",enabled:item.enabled!==false});
 }
 return out;
}
const texts=["brand_label","company_name","industry","location","phone_number","company_email","tagline","mission_statement","core_philosophy","audience_description","business_model_summary","ideal_customer_profile","persona_preset","brand_voice","agent_tone","communication_style","outreach_approach","objection_handling","email_compliance_footer","sms_opt_out_message","call_script_intro","follow_up_cadence","business_hours"] as const;
const arrays=["core_values","strategic_focus_areas","competitive_advantages","key_products_services","pain_points_solved","messaging_themes","cta_preferences","do_not_say","preferred_channel_priority","emoji_allowed_in","subsidiaries","partner_categories"] as const;
const bools=["avoid_em_dashes","require_verified_account"] as const;
const ints=["grammar_accuracy","emoji_frequency"] as const;
export function brandFields(b:Record<string,unknown>){
 const out:Record<string,unknown>={};
 for(const [k,v] of Object.entries(b)){
  if(k==="brandId"||k==="_createNew")continue;
  if((texts as readonly string[]).includes(k)){out[k]=v===null&&k!=="brand_label"?null:checked(v);continue;}
  if((arrays as readonly string[]).includes(k)){if(!Array.isArray(v)||v.length>50)return problem(400,"Invalid brand list");out[k]=v.map(x=>checked(x,500));continue;}
  if((bools as readonly string[]).includes(k)&&typeof v==="boolean"){out[k]=v;continue;}
  if((ints as readonly string[]).includes(k)&&typeof v==="number"&&Number.isInteger(v)&&v>=0&&v<=100){out[k]=v;continue;}
  if(k==="website_url"&&(v===null||v===""||safeLink(v))){out[k]=safeLink(v)||null;continue;}
  if(k==="primary_brand_color"&&(v===null||v===""||color(v))){out[k]=color(v)||null;continue;}
  if(k==="logo_url"&&(v===null||v==="")){out[k]=null;continue;}
  return problem(400,"Unsupported or unsafe brand field");
 }
 return out as Prisma.TeamBrandIdentityUncheckedUpdateInput;
}
export function brandView(b:TeamBrandIdentity){
 const out:Record<string,unknown>={id:b.id,team_id:b.team_id,is_default:b.is_default,setup_completed:b.setup_completed,createdAt:b.createdAt,updatedAt:b.updatedAt,logo_url:null};
 for(const k of texts)out[k]=plain(b[k])||null;
 for(const k of arrays)out[k]=(b[k]||[]).slice(0,50).map(x=>plain(x,500)).filter(Boolean);
 for(const k of bools)out[k]=b[k];for(const k of ints)out[k]=b[k];
 out.website_url=safeLink(b.website_url)||null;out.primary_brand_color=color(b.primary_brand_color)||null;
 out.signature_html=signature(b.signature_html);out.signature_meta=signatureMeta(b.signature_meta);out.resource_links=resources(b.resource_links);
 return out;
}
export async function localBrand(db:DB,a:MailboxActor,id:unknown){
 if(!isObjectId(id))return problem(400,"Invalid brand ID");
 const brand=await db.teamBrandIdentity.findFirst({where:{id,team_id:a.teamId}});if(!brand)return problem(404,"Brand unavailable");return brand;
}
export async function defaultBrand(db:DB,a:MailboxActor){
 const rows=await db.teamBrandIdentity.findMany({where:{team_id:a.teamId,is_default:true},take:2});
 if(rows.length>1)return problem(409,"Default brand requires review");return rows[0];
}
export async function profileRead(req:Request,kind:"signature"|"resources"){
 try{
  const a=await actor(req,false),id=new URL(req.url).searchParams.get("brandId");
  const row=id!==null?await localBrand(prismadb,a,id):await prismadb.users.findFirst({where:{id:a.userId,team_id:a.teamId},select:{signature_html:true,signature_meta:true,signature_updated_at:true,resource_links:true}});
  if(!row)return problem(404,"Profile unavailable");await confirmActor(prismadb,a);
  return reply(kind==="resources"?{resources:resources(row.resource_links)}:{signature_html:signature(row.signature_html),signature_meta:signatureMeta(row.signature_meta),signature_updated_at:"updatedAt" in row?row.updatedAt:row.signature_updated_at});
 }catch(e){return boundaryError(e);}
}
export async function profileWrite(req:Request,kind:"signature"|"resources"){
 try{
  const a=await actor(req),id=new URL(req.url).searchParams.get("brandId"),b=await body(req);
  if(id!==null&&!a.isAdmin)return problem(403,"Local manager required");
  const safe=kind==="resources"?resources(b.resourceLinks):signature(b.signatureHtml);
  if(kind==="resources"&&!Array.isArray(b.resourceLinks))return problem(400,"Invalid resources");
  if(kind==="signature"&&!safe)return problem(400,"Signature text required");
  const data=kind==="resources"?{resource_links:safe as Prisma.InputJsonValue}:{signature_html:safe as string,signature_meta:signatureMeta(b.meta)};
  await prismadb.$transaction(async(db:DB)=>{
   await confirmActor(db,a);
   if(id!==null){const brand=await localBrand(db,a,id);const result=await db.teamBrandIdentity.updateMany({where:{id:brand.id,team_id:a.teamId},data});if(result.count!==1)return problem(409,"Brand changed");}
   else{const result=await db.users.updateMany({where:{id:a.userId,team_id:a.teamId,session_version:a.version},data:{...data,...(kind==="signature"?{signature_updated_at:new Date()}:{})}});if(result.count!==1)return problem(409,"Profile changed");}
   await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:id??a.userId,action:kind==="signature"?"SIGNATURE_UPDATED":"RESOURCE_LINKS_UPDATED"}});
  });
  return reply(kind==="resources"?{status:"ok",resources:safe}:{status:"ok",rendering:"text-only"});
 }catch(e){return boundaryError(e);}
}
