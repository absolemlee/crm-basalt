import {prismadb} from "@/lib/prisma";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {actor,body,reply,boundaryError,plain,localBrand,defaultBrand,safeLink,color} from "@/lib/brand-boundary";
import {isObjectId,leadScope} from "@/lib/tenant-policy";
import {projectAccess} from "@/lib/project-document-policy";
import type {MailboxActor} from "@/lib/mailbox-sync";
export const draftText=(v:unknown,max=10000)=>{
 if(typeof v!=="string"||v.length>max||v.includes("\u0000"))return problem(400,"Invalid prompt text");return v;
};
export async function accessiblePool(db:DB,a:MailboxActor,id:unknown){
 if(!isObjectId(id))return problem(400,"Invalid pool");
 const pool=await db.crm_Lead_Pools.findFirst({where:{id,team_id:a.teamId,status:"ACTIVE",...(a.isAdmin?{}:{OR:[{user:a.userId},{assigned_members:{has:a.userId}}]})},select:{id:true,name:true,description:true}});
 if(!pool)return problem(404,"Pool unavailable");return pool;
}
export async function scopedLead(db:DB,a:MailboxActor,id:unknown){
 if(!isObjectId(id))return problem(400,"Invalid lead");
 const lead=await db.crm_Leads.findFirst({where:{id,...leadScope(a)},select:{id:true,project:true,accountsIDs:true,opt_out:true}});
 if(!lead)return problem(404,"Lead unavailable");
 if(lead.accountsIDs&&!await db.crm_Accounts.findFirst({where:{id:lead.accountsIDs,team_id:a.teamId},select:{id:true}}))return problem(404,"Lead account unavailable");
 if(lead.project)await projectAccess(db,a,lead.project);
 return lead;
}
export async function projectSummary(db:DB,a:MailboxActor,id:unknown){
 await projectAccess(db,a,id);
 const project=await db.boards.findFirst({where:{id:id as string,team_id:a.teamId},select:{title:true,description:true}});
 if(!project)return problem(404,"Project unavailable");return project;
}
export async function draftState(db:DB,a:MailboxActor,v:unknown){
 if(!v||typeof v!=="object"||Array.isArray(v))return problem(400,"Invalid draft state");
 const s=v as Record<string,unknown>,out:Record<string,string|number|boolean>={};
 const booleans=["useEmail","useElevenLabs","useSms","aiOverrideActive","senderOverrideEnabled","showResources","testMode"];
 const texts=["promptOverride","voicePromptOverride","senderOverrideName","senderOverrideTitle","voiceStartTime","selectedTemplate","bgTexture","borderAccent","cardStyle","dividerStyle","senderMode"];
 for(const k of booleans)if(s[k]!==undefined){if(typeof s[k]!=="boolean")return problem(400,"Invalid draft toggle");out[k]=s[k] as boolean;}
 for(const k of texts)if(s[k]!==undefined){const x=s[k];if(k==="promptOverride"||k==="voicePromptOverride"){out[k]=draftText(x);continue;}if(typeof x!=="string"||plain(x,256)!==x)return problem(400,"Invalid draft field");out[k]=x;}
 for(const k of ["active","voiceConcurrency"])if(s[k]!==undefined){const x=s[k];if(typeof x!=="number"||!Number.isInteger(x)||x<1||x>20)return problem(400,"Invalid draft number");out[k]=x;}
 for(const k of ["themeColorOverride","secondaryColorOverride"])if(s[k]!==undefined&&s[k]!==null&&s[k]!==""){if(!color(s[k]))return problem(400,"Invalid draft color");out[k]=color(s[k]);}
 if(s.selectedBrandId){const b=await localBrand(db,a,s.selectedBrandId);out.selectedBrandId=b.id;}
 if(s.meetingLinkOverride){const link=safeLink(s.meetingLinkOverride);if(!link)return problem(400,"Invalid meeting link");out.meetingLinkOverride=link;}
 // External agent IDs/test recipients/transport configuration are never stored in draft snapshots.
 return out;
}
export async function storedPrompt(req:Request,kind:"email"|"voice"|"brand"){
 try{
  const a=await actor(req),b=await body(req);
  const user=await prismadb.users.findFirst({where:{id:a.userId,team_id:a.teamId},select:{name:true}});if(!user)return problem(404,"Account unavailable");
  const lead=b.leadId!==undefined?await scopedLead(prismadb,a,b.leadId):null;
  if(lead?.opt_out)return problem(409,"Lead opted out");
  if(lead?.project&&b.projectId!==undefined&&b.projectId!==lead.project)return problem(409,"Project does not match lead");
  const projectId=b.projectId??lead?.project;
  const project=projectId?await projectSummary(prismadb,a,projectId):null;
  const brand=b.brandId!==undefined?await localBrand(prismadb,a,b.brandId):await defaultBrand(prismadb,a);
  const pool=b.poolId!==undefined?await accessiblePool(prismadb,a,b.poolId):null;
  // Only verified local context; no raw activity history, contact endpoints, caller list data, or provider traffic.
  const context=[brand?.company_name?"Brand: "+plain(brand.company_name,2000):"",project?"Project: "+plain(project.title,500):"",
   project?.description?"Project briefing: "+plain(project.description,2000):"",pool?"Audience: "+plain(pool.name,500):"",
   pool?.description?"Audience briefing: "+plain(pool.description,1000):""].filter(Boolean);
  const name=plain(user.name,128)||"Team representative";
  let prompt:string;
  if(kind==="voice"){
   const roles:Record<string,string>={sales_agent:"Sales agent",solutions_architect:"Solutions architect",account_manager:"Account manager",support_specialist:"Support specialist",custom:"Custom role"};
   const role=typeof b.roleKey==="string"?roles[b.roleKey]:"Sales agent";if(!role)return problem(400,"Invalid role");
   const language=b.language===undefined?"English":plain(b.language,64);if(!language)return problem(400,"Invalid language");
   prompt=["Local voice prompt draft",role+" representing "+name,"Use "+language+". Identify yourself accurately and follow the recipient's consent and opt-out choices.",...context,"Ask clear questions; disclose uncertainty; do not promise unsupported actions or reveal private data. Review the prompt before use. No call is initiated."].join("\n");
  }else{
   const goal=b.goalKeywords===undefined?"Introduce the approved offering and ask whether a discussion is welcome.":plain(b.goalKeywords,1000);
   prompt=["Local outreach prompt draft","Write as "+name+".",...context,"Goal: "+goal,"Use only verified recipient information. Do not invent research or share private records. Respect consent and opt-outs. Return plain-text subject and body for review; do not send."].join("\n");
  }
  await confirmActor(prismadb,a);if(lead)await scopedLead(prismadb,a,lead.id);if(projectId)await projectAccess(prismadb,a,projectId);if(brand)await localBrand(prismadb,a,brand.id);if(pool)await accessiblePool(prismadb,a,pool.id);
  return reply({prompt,mode:"local-template",researchStatus:"not-performed"});
 }catch(e){return boundaryError(e);}
}
export async function providerUnavailable(req:Request){
 try{await actor(req);return reply({error:"AI provider is not yet verified for this tenant",message:"AI provider is not yet verified for this tenant"},409);}catch(e){return boundaryError(e);}
}
