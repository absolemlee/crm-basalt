import { prismadb } from "@/lib/prisma";
import { normalizedTeamRole } from "@/lib/tenant-policy";
import { caseInteractionAuthorized } from "./case-timeline";

type Actor = {userId:string;teamId:string};
type Action = "REDACT" | "REVOKE_CONSENT";
const validId = (id:unknown):id is string => typeof id === "string" && /^[a-f0-9]{24}$/.test(id);

// Only trusted, authenticated server-side callers may provide Actor.
// No public mutation route or automatic scheduler is enabled by this module.
async function managerCase(tx:any, actor:Actor, caseId:string):Promise<boolean>{
  if(!validId(actor?.userId)||!validId(actor?.teamId)||!validId(caseId))return false;
  const principal=await tx.users.findFirst({
    where:{id:actor.userId,team_id:actor.teamId,userStatus:"ACTIVE",mustChangePassword:false,termsAccepted:true},
    select:{id:true,team_role:true}
  });
  if(!principal||!["OWNER","ADMIN","SUPER_ADMIN"].includes(normalizedTeamRole(principal)))return false;
  return caseInteractionAuthorized(tx,actor,caseId);
}

/** Internal one-way metadata suppression, with immutable unique provenance.
 * Source content is never changed. The caller must obtain approved operational
 * authority before using this service on real data.
 */
export async function suppressCaseInteraction(actor:Actor,caseId:string,interactionId:string,action:Action){
  if(!validId(interactionId)||!["REDACT","REVOKE_CONSENT"].includes(action))return {status:400};
  try{
    return await prismadb.$transaction(async(tx:any)=>{
      if(!await managerCase(tx,actor,caseId))return {status:403};
      const key=action==="REDACT"?"redacted_at":"consent_revoked_at";
      const scoped={id:interactionId,team_id:actor.teamId,case_id:caseId};
      const current=await tx.uocInteraction.findFirst({where:scoped,select:{id:true,redacted_at:true,consent_revoked_at:true}});
      if(!current)return {status:404};
      if(current[key]!=null)return {status:200,changed:false};
      const update=await tx.uocInteraction.updateMany({
        where:{...scoped,OR:[{[key]:null},{[key]:{isSet:false}}]},
        data:{[key]:new Date()}
      });
      if(update.count!==1)throw Error("Concurrent suppression");
      // Server-generated identifiers only; never copy source text or reasons.
      await tx.systemActivity.create({data:{
        userId:actor.userId,team_id:actor.teamId,
        action:action==="REDACT"?"UOC_INTERACTION_REDACTED":"UOC_INTERACTION_CONSENT_REVOKED",
        resource:"UocInteraction",details:JSON.stringify({case_id:caseId,interaction_id:interactionId})
      }});
      return {status:200,changed:true};
    });
  }catch{return {status:503};}
}

/** A bounded, manager-only diagnostic. Missing entries are merely counted;
 * deletion/redaction tombstones remain indexed so are never suggested for
 * reinsertion. No repair or historical import is performed.
 */
export async function reviewReceptionReconciliation(actor:Actor,caseId:string){
  try{
    return await prismadb.$transaction(async(tx:any)=>{
      if(!await managerCase(tx,actor,caseId))return {status:403};
      const receipts=await tx.uocReceptionReceipt.findMany({
        where:{team_id:actor.teamId,case_id:caseId,source_id:"appgprj_6b2fc93fc42481918abb3a08a585df4f"},
        select:{id:true},orderBy:{id:"asc"},take:101
      });
      const reviewed=receipts.slice(0,100);
      const current=await tx.uocInteraction.findMany({
        where:{team_id:actor.teamId,case_id:caseId,source_kind:"MAMEYAL_RECEPTION",
          source_record_id:{in:reviewed.map((r:{id:string})=>r.id)}},
        select:{source_record_id:true}
      });
      const known=new Set<string>(current.map((r:{source_record_id:string})=>r.source_record_id));
      return {status:200,reviewed:reviewed.length,missing:reviewed.filter((r:{id:string})=>!known.has(r.id)).length,truncated:receipts.length>100};
    });
  }catch{return {status:503};}
}
