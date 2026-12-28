import {NextResponse} from "next/server";
import {prismadb} from "@/lib/prisma";
import {browserCampaignActor,campaignBody,campaignError,confirmActor,problem} from "@/lib/campaign-policy";
import {isObjectId,leadScope} from "@/lib/tenant-policy";
import type {MailboxActor} from "@/lib/mailbox-sync";
const headers={"Cache-Control":"private, no-store"};
const escape=(s:string)=>s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
function text(v:unknown,max:number):string {
    if(v==null)return "";
    if(typeof v!=="string"||v.length>max)return problem(400,"Invalid preview text");
    return v.replace(/[\u0000-\u001f\u007f]/g," ").trim();
}
function localLabel(v:unknown,max:number){return typeof v==="string"?v.replace(/[\u0000-\u001f\u007f<>]/g," ").replace(/\s+/g," ").trim().slice(0,max):"";}
const styles:Record<string,{color:string;radius:number;font:string}>={minimal:{color:"#334155",radius:4,font:"Arial,sans-serif"},professional:{color:"#1d4ed8",radius:8,font:"Arial,sans-serif"},bold:{color:"#9a3412",radius:12,font:"Arial,sans-serif"},executive:{color:"#854d0e",radius:2,font:"Georgia,serif"},playful:{color:"#a21caf",radius:22,font:"Arial,sans-serif"},newsletter:{color:"#0f766e",radius:0,font:"Georgia,serif"}};
export function previewHtml(template:unknown,subject:string,body:string,brand:string,accent:unknown){
    if(template!=null&&(typeof template!=="string"||!Object.prototype.hasOwnProperty.call(styles,template)))return problem(400,"Unknown preview template");
    const s=styles[(template as string)||"minimal"];
    const color=typeof accent==="string"&&/^#[0-9a-fA-F]{6}$/.test(accent)?accent:s.color;
    return '<div style="max-width:620px;margin:auto;border:1px solid #d6dce5;border-radius:'+s.radius+'px;font-family:'+s.font+';background:#fff;color:#172033;padding:24px"><header style="border-bottom:3px solid '+color+';padding-bottom:12px;font-weight:bold;color:'+color+'">'+escape(brand||"Outreach preview")+'</header><h2>'+escape(subject)+'</h2><div style="white-space:pre-wrap;line-height:1.55">'+escape(body)+'</div><p style="font-size:12px;color:#657184">Local draft preview · review before sending</p></div>';
}
async function brandFor(a:MailboxActor,id:unknown){
    if(id!=null&&id!==""&&!isObjectId(id))return problem(400,"Invalid brand");
    if(id){
        const brand=await prismadb.teamBrandIdentity.findFirst({where:{id:id as string,team_id:a.teamId},select:{company_name:true,primary_brand_color:true}});
        if(!brand)return problem(404,"Brand unavailable");
        return brand;
    }
    const matches=await prismadb.teamBrandIdentity.findMany({where:{team_id:a.teamId,is_default:true},take:2,select:{company_name:true,primary_brand_color:true}});
    return matches.length===1?matches[0]:null;
}
async function leadFor(a:MailboxActor,id:unknown){
    if(!isObjectId(id))return problem(400,"Invalid lead ID");
    const lead=await prismadb.crm_Leads.findFirst({where:{id,...leadScope(a)},select:{id:true,firstName:true,lastName:true,company:true,project:true,accountsIDs:true,opt_out:true}});
    if(!lead)return problem(404,"Lead unavailable");
    if(lead.opt_out)return problem(409,"Lead has opted out");
    if(lead.accountsIDs&&!await prismadb.crm_Accounts.findFirst({where:{id:lead.accountsIDs,team_id:a.teamId},select:{id:true}}))return problem(409,"Lead account requires review");
    let project={title:"",description:""};
    if(lead.project){
        const found=await prismadb.boards.findFirst({where:{id:lead.project,team_id:a.teamId,...(a.isAdmin?{}:{OR:[{user:a.userId},{createdBy:a.userId},{sharedWith:{has:a.userId}},{project_members:{some:{user:a.userId}}}]})},select:{title:true,description:true}});
        if(!found)return problem(409,"Lead project requires review");
        project={title:localLabel(found.title,200),description:localLabel(found.description,2000)};
    }
    return {lead,project};
}
export async function leadPreview(req:Request,id:unknown,channel:"email"|"sms"){
    try {
        const a=await browserCampaignActor(req);const b=await campaignBody(req);
        const {lead,project}=await leadFor(a,id);
        const brand=await brandFor(a,b.brandId);
        const sender=await prismadb.users.findFirst({where:{id:a.userId,team_id:a.teamId},select:{name:true}});
        if(!sender)return problem(401,"Actor unavailable");
        text(b.promptOverride,16000);text(b.meetingLinkOverride,2048);
        if(b.includeResearch!==undefined&&typeof b.includeResearch!=="boolean")return problem(400,"Invalid research request");
        const greeting=localLabel(lead.firstName,40)||"there";
        const from=localLabel(sender.name,50)||"our team";
        const company=localLabel(brand?.company_name,65);
        const introduction=company?from+" from "+company:from;
        const subject="An introduction"+(company?" from "+company:"");
        const bodyText="Hi "+greeting+",\n\nI'm "+introduction+". I'd welcome the chance to introduce our work and learn more about your needs. Would you be open to a brief conversation?\n\nThank you,\n"+from;
        const sms=("Hi "+greeting+", I'm "+introduction+". Would you be open to a brief introduction?").slice(0,260)+" Reply STOP to opt out.";
        // These are transparent local drafts; never send record data, user prompts, URLs or credentials to an external service.
        await confirmActor(prismadb,a);
        const meta={generation:"local-draft",researchStatus:"not-performed",notice:"Local draft only. AI generation, external research and unverified links are disabled pending provider validation."};
        if(channel==="sms")return NextResponse.json({body:sms,...meta},{headers});
        const html=previewHtml(b.templateId,subject,bodyText,company,brand?.primary_brand_color);
        return NextResponse.json({subject,bodyText,html,project,researchSummary:"",...meta},{headers});
    } catch(e){return campaignError(e);}
}
export async function templatePreview(req:Request){
    try{
        const a=await browserCampaignActor(req);const b=await campaignBody(req);
        const brand=await brandFor(a,b.brandId);
        const props=b.props??{};
        if(typeof props!=="object"||Array.isArray(props))return problem(400,"Invalid template props");
        const subject=text(props.subjectPreview,250)||"An introduction";
        // Only subject/body are accepted as inert text. No HTML signature, remote images, object URLs, presigning, resource links, or caller origin.
        const body=props.bodyText==null?"Hello,\n\nI'd welcome a chance to learn more about your needs and introduce our work.\n\nThank you.":typeof props.bodyText==="string"&&props.bodyText.length<=16000?props.bodyText:problem(400,"Invalid preview body");
        const name=localLabel(brand?.company_name,100);
        const html=previewHtml(b.templateId,subject,body,name,props.brand?.accentColor??brand?.primary_brand_color);
        await confirmActor(prismadb,a);
        return NextResponse.json({html,generation:"local-draft",notice:"Local template preview; external media, resource links and HTML signatures omitted."},{headers});
    }catch(e){return campaignError(e);}
}
