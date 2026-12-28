import {randomBytes} from "node:crypto";
import {NextResponse} from "next/server";
import {prismadb} from "@/lib/prisma";
import {browserCampaignActor,campaignBody,campaignError,problem,confirmActor,type DB} from "@/lib/campaign-policy";
import {contactBinding,caseBearer,issueToken,tokenDigest,parsePermissions,requireManager,noStore} from "@/lib/portal-access";
import {isObjectId} from "@/lib/tenant-policy";
export async function POST(req:Request){
    try{
        const b=await campaignBody(req);
        if(b.action==="login"){
            return await prismadb.$transaction(async(db:DB)=>{
                const a=await caseBearer(db,b.token);
                if(b.email!==undefined&&(typeof b.email!=="string"||b.email.trim().toLowerCase()!==a.contact.email?.trim().toLowerCase()))return problem(401,"Portal access unavailable");
                if((await db.crm_Portal_Token.updateMany({where:{id:a.grant.id,is_active:true,expires_at:{gt:new Date()}},data:{last_login:new Date(),login_count:{increment:1}}})).count!==1)return problem(401,"Portal access unavailable");
                return NextResponse.json({success:true,contact:{firstName:a.contact.first_name,lastName:a.contact.last_name,email:a.contact.email},permissions:a.grant.permissions},{headers:noStore});
            });
        }
        if(!["invite","revoke"].includes(b.action))return problem(400,"Unknown action");
        const actor=await browserCampaignActor(req);requireManager(actor);
        if(!isObjectId(b.contact_id))return problem(400,"Contact ID required");
        return await prismadb.$transaction(async(db:DB)=>{
            await confirmActor(db,actor);
            const c=await contactBinding(db,b.contact_id,actor.teamId);
            const nonce=randomBytes(32).toString("hex");
            if((await db.crm_Contacts.updateMany({where:{id:c.contact.id,team_id:actor.teamId},data:{portal_access_nonce:nonce}})).count!==1)return problem(409,"Contact changed");
            if(b.action==="revoke"){
                await db.crm_Portal_Token.updateMany({where:{contact_id:c.contact.id,team_id:actor.teamId,is_active:true},data:{is_active:false}});
                await db.systemActivity.create({data:{team_id:actor.teamId,userId:actor.userId,resource:c.contact.id,action:"CASE_PORTAL_REVOKED"}});
                return NextResponse.json({revoked:true},{headers:noStore});
            }
            const permissions=parsePermissions(b.permissions??["view_cases","create_cases"]);
            const days=b.expires_days??7;
            if(!Number.isInteger(days)||days<1||days>30)return problem(400,"Expiry must be 1–30 days");
            const token=issueToken("case"),expires=new Date(Date.now()+days*86400000);
            await db.crm_Portal_Token.updateMany({where:{contact_id:c.contact.id,team_id:actor.teamId,is_active:true},data:{is_active:false}});
            await db.crm_Portal_Token.create({data:{contact_id:c.contact.id,team_id:actor.teamId,issued_by:actor.userId,grant_nonce:nonce,account_id:c.accountId,token:tokenDigest(token),permissions,expires_at:expires,case_create_count:0}});
            await db.systemActivity.create({data:{team_id:actor.teamId,userId:actor.userId,resource:c.contact.id,action:"CASE_PORTAL_INVITED"}});
            return NextResponse.json({token,expires_at:expires},{headers:noStore});
        });
    }catch(e){return campaignError(e);}
}
