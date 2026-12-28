import {prismadb} from "@/lib/prisma";
import {problem} from "@/lib/campaign-policy";
export async function supportOperator(){
 const {accountActor,AccountAccessError}=await import("@/lib/account-access");
 try{const a=await accountActor();if(!a.platform)return problem(403,"Platform support authorization required");return a;}
 catch(e){if(e instanceof AccountAccessError)return problem(e.status,"Platform support authorization required");throw e;}
}
export async function supportInbox(limit:unknown=20){
 const a=await supportOperator();if(typeof limit!=="number"||!Number.isInteger(limit)||limit<1||limit>100)return problem(400,"Invalid limit");
 const data=await prismadb.supportTicket.findMany({take:limit,orderBy:{createdAt:"desc"},select:{id:true,name:true,email:true,subject:true,message:true,source:true,status:true,createdAt:true}});
 const current=await supportOperator();if(current.id!==a.id||current.session_version!==a.session_version)return problem(401,"Authorization changed");
 await prismadb.systemActivity.create({data:{userId:a.id,action:"PLATFORM_SUPPORT_INBOX_READ",resource:"support-inbox"}});
 return data;
}
