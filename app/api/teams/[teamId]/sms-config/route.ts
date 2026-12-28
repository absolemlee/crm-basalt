import {NextResponse} from "next/server";
import {prismadb} from "@/lib/prisma";
import {accountActor,accountHandler,accountDeny} from "@/lib/account-access";
import {mailboxBrowserActor,mailboxOrigin} from "@/lib/mailbox-connection";
import {confirmActor,campaignBody,CampaignError,type DB} from "@/lib/campaign-policy";
import {isObjectId} from "@/lib/tenant-policy";
import {encryptSecret,decryptSecret} from "@/lib/encryption";
import type {Prisma} from "@prisma/client";

const secretFields=new Set(["brand_ein","brand_street","brand_city","brand_state","brand_postal_code","brand_contact_email","brand_contact_phone","brand_support_email","brand_support_phone"]);
const draftFields=new Set(["brand_name","brand_vertical","brand_company_type","brand_website_url","brand_country_code","campaign_use_case","campaign_description","campaign_message_flow","campaign_help_message","campaign_opt_out_message",...Array.from(secretFields)]);
const verifiedFields=new Set(["brand_registration_id","campaign_registration_id","phone_number_id","phone_number","phone_number_arn","phone_number_status","brand_status","campaign_status"]);
async function authorized(teamId:string,req:Request,mutation:boolean){
    if(!isObjectId(teamId))return accountDeny(400,"Invalid tenant");
    if(mutation&&(req.headers.get("sec-fetch-site")==="cross-site"||(req.headers.get("origin")&&req.headers.get("origin")!==mailboxOrigin())))return accountDeny(403,"Cross-origin change denied");
    const a=await accountActor();
    if(a.platform)return {id:a.id,platform:true,actor:null,version:a.session_version};
    const local=await mailboxBrowserActor();
    if(!local||!local.isAdmin||local.teamId!==teamId)return accountDeny(403,"Tenant manager required");
    return {id:local.userId,platform:false,actor:local,version:local.version};
}
function view(config:any){
    if(!config)return null;
    const result={...config};
    for(const field of Array.from(secretFields))if(result[field])result[field]=decryptSecret(result[field]);
    return result;
}
export async function GET(req:Request,{params}:{params:Promise<{teamId:string}>}){
    return accountHandler(async()=>{
        const {teamId}=await params;await authorized(teamId,req,false);
        return NextResponse.json(view(await prismadb.teamSmsConfig.findUnique({where:{team_id:teamId}})),{headers:{"Cache-Control":"no-store"}});
    });
}
export async function POST(req:Request,{params}:{params:Promise<{teamId:string}>}){
    return accountHandler(async()=>{
        const {teamId}=await params;const a=await authorized(teamId,req,true);
        let body:any;try{body=await campaignBody(req);}catch(e){return accountDeny(e instanceof CampaignError?e.status:400,"Invalid configuration");}
        if(body.team_id!==undefined&&body.team_id!==teamId)return accountDeny(403,"Tenant override denied");
        return await prismadb.$transaction(async(db:DB)=>{
            if(a.actor)await confirmActor(db,a.actor);
            else{
                const current=await db.users.findFirst({where:{id:a.id,team_role:"PLATFORM_ADMIN",userStatus:"ACTIVE",session_version:a.version},select:{id:true}});
                if(!current)return accountDeny(403,"Platform authorization changed");
            }
            if(!await db.team.findFirst({where:{id:teamId,status:"ACTIVE"},select:{id:true}}))return accountDeny(404,"Tenant unavailable");
            const existing=await db.teamSmsConfig.findUnique({where:{team_id:teamId}});
            const old=view(existing);
            const data:Record<string,any>={};
            for(const [k,v] of Object.entries(body)){
                if(k==="id"||k==="team_id"||k==="createdAt"||k==="updatedAt"||k.endsWith("_at"))continue;
                if(draftFields.has(k)){
                    if(v!==null&&(typeof v!=="string"||v.length>4000))return accountDeny(400,"Invalid registration data");
                    if(old?.[k]===v)continue;
                    // Changing reviewed registration data requires a new review, never reuse approved transport.
                    if(!a.platform&&(existing?.brand_status==="APPROVED"||existing?.campaign_status==="APPROVED"))return accountDeny(409,"Approved registration changes require platform review");
                    data[k]=secretFields.has(k)&&v?encryptSecret(v as string):v;
                }else if(verifiedFields.has(k)){
                    if(v===old?.[k]||(v==="PENDING"&&!existing&&!a.platform))continue;
                    if(!a.platform)return accountDeny(403,"Provider approval fields require platform review");
                    if(v!==null&&(typeof v!=="string"||v.length>512))return accountDeny(400,"Invalid provider field");
                    if(k.endsWith("_status")&&k!=="phone_number_status"&&v!==null&&!["PENDING","SUBMITTED","APPROVED","DENIED","REQUIRES_UPDATE"].includes(v as string))return accountDeny(400,"Invalid provider status");
                    data[k]=v;
                }else if(k==="campaign_sample_messages"){
                    if(!Array.isArray(v)||v.length>5||!v.every(x=>typeof x==="string"&&x.length<=1000))return accountDeny(400,"Invalid samples");
                    if(JSON.stringify(v)===JSON.stringify(old?.[k]||[]))continue;
                    if(!a.platform&&(existing?.brand_status==="APPROVED"||existing?.campaign_status==="APPROVED"))return accountDeny(409,"Approved registration changes require platform review");
                    data[k]=v;
                }else if(k==="sms_enabled"){
                    if(typeof v!=="boolean")return accountDeny(400,"Invalid setting");
                    if(!a.platform&&v&&old?.sms_enabled!==true)return accountDeny(403,"Activation requires platform review");
                    data[k]=v;
                }else if(k==="daily_limit"||k==="monthly_budget"){
                    if(v!==null&&(typeof v!=="number"||!Number.isFinite(v)||v<0||v>100000||(k==="daily_limit"&&(!Number.isInteger(v)||v>1000))))return accountDeny(400,"Invalid limit");
                    data[k]=v;
                }else return accountDeny(400,"Unknown configuration field");
            }
            const cfg=await db.teamSmsConfig.upsert({where:{team_id:teamId},create:{team_id:teamId,...data} as Prisma.TeamSmsConfigUncheckedCreateInput,update:data});
            await db.systemActivity.create({data:{team_id:teamId,userId:a.id,resource:teamId,action:"SMS_CONFIG_UPDATED"}});
            return NextResponse.json(view(cfg),{headers:{"Cache-Control":"no-store"}});
        });
    });
}
