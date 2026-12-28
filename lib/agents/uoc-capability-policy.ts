import { z } from "zod";
const id = z.string().regex(/^[a-f0-9]{24}$/);
const identity = z.object({id,owner_id:id,home_team_id:id,kind:z.enum(["PERSONAL","RECEPTION","SPECIALIST"]),status:z.literal("ACTIVE"),revision:z.number().int().nonnegative()}).strict();
const grant = z.object({agent_id:id,actor_id:id,team_id:id,capability:z.string(),version:z.number().int(),resource_id:id,expires_at:z.date(),revoked_at:z.date().nullable(),agent_revision:z.number().int()}).strict();
const request = z.object({actor_id:id,team_id:id,agent_id:id,resource_id:id,capability:z.string(),version:z.number().int(),input:z.unknown()}).strict();
// Only a synthetic, side-effect-free capability is registered in this increment.
const echoInput=z.object({text:z.string().max(1000)}).strict();
const echoOutput=z.object({text:z.string().max(1000)}).strict();
export function authorizeSyntheticCapability(raw:unknown, agent:unknown, grants:unknown[], actorResourceAuthorized:boolean, now:Date) {
  const r=request.parse(raw), a=identity.parse(agent);
  if(actorResourceAuthorized!==true || !Number.isFinite(now.getTime()) || a.id!==r.agent_id || r.capability!=="synthetic.echo" || r.version!==1) throw Error("Denied");
  const allowed=grants.some(rawGrant=>{
    const g=grant.safeParse(rawGrant);
    if(!g.success)return false;
    const v=g.data;
    return v.agent_id===a.id && v.actor_id===r.actor_id && v.team_id===r.team_id && v.resource_id===r.resource_id && v.capability===r.capability && v.version===r.version && v.agent_revision===a.revision && v.revoked_at===null && v.expires_at>now;
  });
  if(!allowed)throw Error("Denied");
  return echoInput.parse(r.input);
}
export function validateSyntheticOutput(output:unknown){return echoOutput.parse(output);}
