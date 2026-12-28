import {createHash,randomBytes} from "node:crypto";
import {prismadb} from "@/lib/prisma";
import {isObjectId,leadScope} from "@/lib/tenant-policy";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import type {MailboxActor} from "@/lib/mailbox-sync";
export const noStore={"Cache-Control":"no-store","Referrer-Policy":"no-referrer"};
export const tokenDigest=(token:string)=>"sha256:"+createHash("sha256").update(token).digest("hex");
export const issueToken=(kind:"case"|"message")=>"uoc-"+kind+"-"+randomBytes(32).toString("hex");
export const validToken=(token:unknown,kind:"case"|"message"):token is string=>typeof token==="string"&&new RegExp("^uoc-"+kind+"-[0-9a-f]{64}$").test(token);
export const requireManager=(a:MailboxActor)=>{if(!a.isAdmin)return problem(403,"Tenant manager required");};
export async function managedPortal(db:DB,a:MailboxActor,id:unknown){
    await confirmActor(db,a);requireManager(a);
    if(!isObjectId(id))return problem(400,"Invalid portal ID");
    const p=await db.crm_Message_Portal.findFirst({where:{id,team_id:a.teamId}});
    if(!p)return problem(404,"Portal unavailable");
    if(p.project&&!await db.boards.findFirst({where:{id:p.project,team_id:a.teamId},select:{id:true}}))return problem(409,"Portal project requires review");
    return p;
}
export async function linkedRecipient(db:DB,a:MailboxActor,pid:string,id:unknown){
    if(!isObjectId(id))return problem(400,"Invalid recipient ID");
    const r=await db.crm_Portal_Recipient.findFirst({where:{id,portal:pid}});
    if(!r)return problem(404,"Recipient unavailable");
    if(!r.lead||!await db.crm_Leads.findFirst({where:{id:r.lead,...leadScope(a)},select:{id:true}}))return problem(409,"Recipient link requires review");
    return r;
}
const permitted=new Set(["view_cases","create_cases"]);
export function parsePermissions(value:unknown):string[]{
    if(!Array.isArray(value)||!value.length||!value.every(v=>typeof v==="string"&&permitted.has(v)))return problem(400,"Invalid case portal permissions");
    return Array.from(new Set<string>(value));
}
export async function contactBinding(db:DB,id:unknown,team:string){
    if(!isObjectId(id)||!isObjectId(team))return problem(401,"Portal access unavailable");
    const c=await db.crm_Contacts.findFirst({where:{id,team_id:team,status:true},select:{id:true,team_id:true,first_name:true,last_name:true,email:true,portal_access_nonce:true,accountsIDs:true,account:true,assigned_team:{select:{status:true}}}});
    if(!c||c.assigned_team?.status!=="ACTIVE")return problem(401,"Portal access unavailable");
    if(c.accountsIDs&&c.account&&c.accountsIDs!==c.account)return problem(401,"Portal access unavailable");
    const accountId=c.accountsIDs||c.account||null;
    if(accountId&&!await db.crm_Accounts.findFirst({where:{id:accountId,team_id:team},select:{id:true}}))return problem(401,"Portal access unavailable");
    return{contact:c,accountId};
}
export async function caseBearer(db:DB,token:unknown,permission?:string){
    if(!validToken(token,"case"))return problem(401,"Invalid or expired portal access");
    const grant=await db.crm_Portal_Token.findUnique({where:{token:tokenDigest(token)}});
    if(!grant||!grant.is_active||!grant.expires_at||grant.expires_at<=new Date()||!isObjectId(grant.team_id)||!grant.issued_by||grant.ip_whitelist.length)return problem(401,"Invalid or expired portal access");
    const binding=await contactBinding(db,grant.contact_id,grant.team_id);
    if(!grant.grant_nonce||binding.contact.portal_access_nonce!==grant.grant_nonce||binding.accountId!==(grant.account_id||null))return problem(401,"Portal account changed");
    if(permission&&!grant.permissions.includes(permission))return problem(403,"Portal permission denied");
    return{grant,...binding,teamId:grant.team_id};
}
export function authBearer(req:Request){
    const h=req.headers.get("authorization");
    return h?.startsWith("Bearer ")?h.slice(7):null;
}
export async function publicMessage(slug:string,token:unknown){
    if(!validToken(token,"message"))return null;
    const r=await prismadb.crm_Portal_Recipient.findUnique({where:{access_token:tokenDigest(token)},include:{assigned_portal:true}});
    if(!r||r.is_opted_out||r.pin_code||!r.token_expires_at||r.token_expires_at<=new Date()||r.assigned_portal.portal_slug!==slug||r.assigned_portal.require_registration||!isObjectId(r.assigned_portal.team_id)||!r.lead)return null;
    const p=r.assigned_portal;
    const team=await prismadb.team.findFirst({where:{id:p.team_id!,status:"ACTIVE"},select:{id:true}});
    if(!team||p.project&&!await prismadb.boards.findFirst({where:{id:p.project,team_id:team.id},select:{id:true}}))return null;
    const lead=await prismadb.crm_Leads.findFirst({where:{id:r.lead,team_id:team.id},select:{email:true,opt_out:true}});
    if(!lead||lead.opt_out||lead.email?.trim().toLowerCase()!==r.email.trim().toLowerCase())return null;
    const link=await prismadb.crm_Portal_Message_Recipient.findFirst({where:{recipient:r.id,assigned_message:{is:{portal:p.id}}},orderBy:{createdAt:"desc"},include:{assigned_message:true}});
    return{recipient:r,portal:p,message:link?.assigned_message||null};
}
