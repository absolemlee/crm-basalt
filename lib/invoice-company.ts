import {createHash} from "node:crypto";
import {prismadb} from "@/lib/prisma";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {boundedJson} from "@/lib/public-intake-boundary";
import {projectResponse} from "@/lib/project-boundary";
import {plain,safeLink} from "@/lib/brand-boundary";
import type {MailboxActor} from "@/lib/mailbox-sync";
const allowed=["company_name","is_person","email","email_accountant","phone_prefix","phone","mobile_prefix","mobile","fax_prefix","fax","website","street","city","state","zip","country","country_code","billing_street","billing_city","billing_state","billing_zip","billing_country","billing_country_code","currency","currency_symbol","VAT_number","TAX_number","bank_name","bank_account","bank_code","bank_IBAN","bank_SWIFT"];
export async function companySettings(req:Request,a:MailboxActor,mode:"POST"|"PUT"){
 if(!a.isAdmin)return problem(403,"Financial settings require tenant manager");
 const x=await boundedJson(req);if(Object.keys(x).some(k=>!allowed.includes(k)))return problem(400,"Unsupported settings field");
 const data:Record<string,unknown>={};for(const k of allowed){const v=x[k];if(v===undefined)continue;
 if(k==="is_person"){if(typeof v!=="boolean")return problem(400,"Invalid setting");data[k]=v;continue;}
 if(typeof v!=="string"||plain(v,256)!==v)return problem(400,"Invalid setting");
 if((k==="email"||k==="email_accountant")&&v&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))return problem(400,"Invalid email");
 if(k==="website"&&v&&!safeLink(v))return problem(400,"Invalid website");
 if(k==="currency"&&v&&!/^[A-Z]{3}$/.test(v))return problem(400,"Invalid currency");
 data[k]=v;
 }
 await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const rows=await db.myAccount.findMany({where:{team_id:a.teamId},take:2});if(rows.length>1)return problem(409,"Duplicate company settings require review");if(mode==="POST"){
 if(rows.length)return problem(409,"Company settings already exist");if(typeof data.company_name!=="string"||!data.company_name.trim()||typeof data.VAT_number!=="string")return problem(400,"Company name and tax identifier required");
 await db.myAccount.create({data:{...data,company_name:data.company_name,VAT_number:data.VAT_number,id:createHash("sha256").update("invoice-company:"+a.teamId).digest("hex").slice(0,24),v:0,team_id:a.teamId}});
 }else{if(rows.length!==1)return problem(404,"Company settings unavailable");await db.myAccount.update({where:{id:rows[0].id,team_id:a.teamId},data});}
 await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:a.teamId,action:"INVOICE_COMPANY_SETTINGS_UPDATED"}});
 });return projectResponse({success:true,message:"Settings saved"});
}
