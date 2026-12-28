import {NextResponse} from "next/server";
import {randomBytes} from "node:crypto";
import {prismadb} from "@/lib/prisma";
import {caseBearer,authBearer,noStore} from "@/lib/portal-access";
import {campaignBody,campaignError,problem,type DB} from "@/lib/campaign-policy";
export async function GET(req:Request){
    try{
        const a=await caseBearer(prismadb,authBearer(req),"view_cases");
        const cases=await prismadb.crm_Cases.findMany({where:{team_id:a.teamId,contact_id:a.contact.id,...(a.accountId?{account_id:a.accountId}:{OR:[{account_id:null},{account_id:{isSet:false}}]})},select:{
            id:true,case_number:true,subject:true,status:true,priority:true,createdAt:true,updatedAt:true,closedAt:true,
            comments:{where:{is_public:true},select:{body:true,createdAt:true},orderBy:{createdAt:"desc"},take:5}
        },orderBy:{createdAt:"desc"},take:100});
        return NextResponse.json(cases,{headers:noStore});
    }catch(e){return campaignError(e);}
}
export async function POST(req:Request){
    try{
        const b=await campaignBody(req);
        if(typeof b.subject!=="string"||!b.subject.trim()||b.subject.length>200||typeof b.description!=="undefined"&&(typeof b.description!=="string"||b.description.length>10000))return problem(400,"Valid subject and description required");
        if(b.priority!==undefined&&!["LOW","MEDIUM","HIGH","CRITICAL"].includes(b.priority))return problem(400,"Invalid priority");
        return await prismadb.$transaction(async(db:DB)=>{
            const a=await caseBearer(db,authBearer(req),"create_cases");
            const updated=await db.crm_Portal_Token.updateMany({where:{id:a.grant.id,is_active:true,expires_at:{gt:new Date()},case_create_count:{lt:100}},data:{case_create_count:{increment:1}}});
            if(updated.count!==1)return problem(429,"Portal case limit or authorization changed");
            const c=await db.crm_Cases.create({data:{case_number:"CS-P-"+randomBytes(10).toString("hex"),subject:b.subject.trim(),description:b.description||null,priority:b.priority||"MEDIUM",origin:"PORTAL",contact_id:a.contact.id,account_id:a.accountId,team_id:a.teamId}});
            await db.systemActivity.create({data:{team_id:a.teamId,resource:c.id,action:"CASE_PORTAL_CREATED"}});
            return NextResponse.json({id:c.id,case_number:c.case_number,status:c.status},{headers:noStore});
        });
    }catch(e){return campaignError(e);}
}
