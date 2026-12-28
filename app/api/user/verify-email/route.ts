import {prismadb} from "@/lib/prisma";
import {actor,reply,boundaryError} from "@/lib/brand-boundary";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {canonicalEmail} from "@/lib/session-policy";
import {securityMailConfig,securityIdentityStatus,initiateSecurityIdentity} from "@/lib/security-mail";
import {securityRate} from "@/lib/password-reset";
async function own(req:Request,mutation:boolean){
 const a=await actor(req,mutation),u=await prismadb.users.findFirst({where:{id:a.userId,team_id:a.teamId},select:{email:true,uocSesVerifiedEmail:true,uocSesVerifiedAt:true,sesEmailVerified:true}});
 if(!u||canonicalEmail(u.email)!==u.email)return problem(409,"Account email unavailable");
 return{a,u};
}
export async function GET(req:Request){try{
 const {a,u}=await own(req,false);
 const c=securityMailConfig();if(!c)return reply({verified:false,status:"PROVIDER_NOT_CONFIGURED",email:u.email});
 if(!await securityRate("identity-check",a.userId,12,60000))return problem(429,"Try again later");
 const status=await securityIdentityStatus(c,u.email);
 if(status==="VERIFIED"){
  await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,a);const r=await db.users.updateMany({where:{id:a.userId,team_id:a.teamId,email:u.email,session_version:a.version},data:{sesEmailVerified:true,uocSesVerifiedEmail:u.email,uocSesVerifiedAt:new Date()}});if(r.count!==1)return problem(409,"Account changed");if(u.uocSesVerifiedEmail!==u.email||!u.uocSesVerifiedAt)await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:a.userId,action:"EMAIL_IDENTITY_VERIFIED"}});});
 }else if(u.uocSesVerifiedEmail===u.email){await prismadb.users.updateMany({where:{id:a.userId,team_id:a.teamId,email:u.email,session_version:a.version},data:{sesEmailVerified:false,uocSesVerifiedEmail:null,uocSesVerifiedAt:null}});}
 await confirmActor(prismadb,a);return reply({verified:status==="VERIFIED",status,email:u.email});
}catch(e){return boundaryError(e);}}
export async function POST(req:Request){try{
 const {a,u}=await own(req,true),c=securityMailConfig();if(!c)return problem(409,"Email identity provider is not configured");
 if(!await securityRate("identity-request",a.userId,2)||!await securityRate("identity-global","all",250))return problem(429,"Try again later");
 await confirmActor(prismadb,a);const initiated=await initiateSecurityIdentity(c,u.email);return reply({message:initiated?"Verification requested":"Identity already exists; check status",email:u.email});
}catch(e){return boundaryError(e);}}
export async function PUT(req:Request){try{await actor(req);return problem(403,"Email verification cannot be bypassed");}catch(e){return boundaryError(e);}}
