import {createHash,createHmac,randomBytes} from "node:crypto";
import {prismadb} from "@/lib/prisma";
import {canonicalEmail} from "@/lib/session-policy";
import {isObjectId} from "@/lib/tenant-policy";
import {hashPassword} from "@/lib/password-utils";
import {securityMailConfig,sendResetMail} from "@/lib/security-mail";
import type {Prisma} from "@prisma/client";
type DB=Prisma.TransactionClient;
const TTL=15*60*1000;
const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
const userSelect={id:true,email:true,team_id:true,userStatus:true,password:true,session_version:true,assigned_team:{select:{status:true}}} as const;
type Account=Prisma.UsersGetPayload<{select:typeof userSelect}>;
const eligible=(u:Account|null):u is Account=>!!u&&u.userStatus==="ACTIVE"&&!!u.password&&isObjectId(u.team_id)&&u.assigned_team?.status==="ACTIVE"&&Number.isSafeInteger(u.session_version);
export async function securityRate(kind:string,subject:string,limit:number,window=TTL){
 const secret=process.env.JWT_SECRET;if(!secret)return false;
 const key=createHmac("sha256",secret).update("uoc-security-rate-v1:"+kind+":"+subject).digest("hex");
 const now=new Date(),expiresAt=new Date(now.getTime()+window);
 try{
  const old: {id:string}[]=await prismadb.credentialAttempt.findMany({where:{expiresAt:{lte:now}},take:20,select:{id:true}});
  if(old.length)await prismadb.credentialAttempt.deleteMany({where:{id:{in:old.map(x=>x.id)},expiresAt:{lte:now}}});
  if((await prismadb.credentialAttempt.updateMany({where:{key,expiresAt:{lte:now}},data:{attempts:1,expiresAt}})).count===1)return true;
  if((await prismadb.credentialAttempt.updateMany({where:{key,expiresAt:{gt:now},attempts:{lt:limit}},data:{attempts:{increment:1}}})).count===1)return true;
  await prismadb.credentialAttempt.create({data:{key,attempts:1,expiresAt}});return true;
 }catch{return false;}
}
export async function issuePasswordReset(input:unknown,send:typeof sendResetMail=sendResetMail,config=securityMailConfig()){
 const email=canonicalEmail(input);if(!email||!config)return false;
 if(!await securityRate("reset-request",email,3)||!await securityRate("reset-global","all",250))return false;
 // Only exact canonical, active local password account. Unknown and ineligible get same HTTP response.
 const u:Account|null=await prismadb.users.findUnique({where:{email},select:userSelect});if(!eligible(u))return false;
 const raw=randomBytes(32).toString("base64url"),token=digest(raw),expiresAt=new Date(Date.now()+TTL);
 const claim=await prismadb.$transaction(async(db:DB)=>{
  const current=await db.users.findUnique({where:{id:u.id},select:userSelect});if(!eligible(current)||current.email!==email||current.session_version!==u.session_version||current.team_id!==u.team_id)return false;
  const record=await db.uocPasswordReset.findUnique({where:{userId:u.id}});
  // Never cancel a usable or uncertain reset by another unauthenticated request.
  if(record&&record.expiresAt>new Date()&&record.sessionVersion===u.session_version&&record.state!=="USED")return false;
  const data={teamId:u.team_id!,email,sessionVersion:u.session_version,tokenHash:token,expiresAt,state:"PENDING",receipt:null};
  if(record){const r=await db.uocPasswordReset.updateMany({where:{id:record.id,tokenHash:record.tokenHash,sessionVersion:record.sessionVersion,state:record.state},data});if(r.count!==1)return false;}
  else await db.uocPasswordReset.create({data:{...data,userId:u.id}});
  return true;
 }).catch(()=>false);
 if(!claim)return false;
 try{
  const receipt=await send(config,email,config.origin+"/reset-password/"+raw);
  if(typeof receipt!=="string"||!receipt.length||receipt.length>256)throw new Error("Receipt unavailable");
  return await prismadb.$transaction(async(db:DB)=>{
   const current=await db.users.findUnique({where:{id:u.id},select:userSelect});
   if(!eligible(current)||current.session_version!==u.session_version||current.email!==email||current.team_id!==u.team_id)return false;
   const r=await db.uocPasswordReset.updateMany({where:{userId:u.id,tokenHash:token,sessionVersion:u.session_version,state:"PENDING",expiresAt:{gt:new Date()}},data:{state:"READY",receipt}});
   if(r.count!==1)return false;
   await db.systemActivity.create({data:{team_id:u.team_id!,userId:u.id,resource:u.id,action:"PASSWORD_RESET_ISSUED"}});return true;
  });
 }catch{await prismadb.uocPasswordReset.updateMany({where:{userId:u.id,tokenHash:token,state:"PENDING"},data:{state:"REVIEW_REQUIRED"}}).catch(()=>{});return false;}
}
export async function consumePasswordReset(raw:unknown,password:unknown){
 if(typeof raw!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(raw)||typeof password!=="string"||password.length<8||password.length>128||password.includes("\u0000"))return false;
 const tokenHash=digest(raw);
 if(!await securityRate("reset-redeem",tokenHash,5)||!await securityRate("reset-redeem-global","all",250))return false;
 const record=await prismadb.uocPasswordReset.findUnique({where:{tokenHash}});
 if(!record||record.state!=="READY"||!record.receipt||record.expiresAt<=new Date())return false;
 const hashed=await hashPassword(password);
 return prismadb.$transaction(async(db:DB)=>{
  const u=await db.users.findUnique({where:{id:record.userId},select:userSelect});
  if(!eligible(u)||u.email!==record.email||u.team_id!==record.teamId||u.session_version!==record.sessionVersion)return false;
  const claim=await db.uocPasswordReset.updateMany({where:{id:record.id,tokenHash,state:"READY",expiresAt:{gt:new Date()},sessionVersion:u.session_version},data:{state:"USED"}});
  if(claim.count!==1)return false;
  const updated=await db.users.updateMany({where:{id:u.id,email:u.email,team_id:u.team_id,userStatus:"ACTIVE",session_version:u.session_version},data:{password:hashed,session_version:{increment:1},mustChangePassword:false,resetToken:null,resetTokenExpires:null}});
  if(updated.count!==1)throw new Error("Account changed");
  await db.systemActivity.create({data:{team_id:record.teamId,userId:u.id,resource:u.id,action:"PASSWORD_RESET_CONSUMED"}});return true;
 }).catch(()=>false);
}
