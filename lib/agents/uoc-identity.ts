import { z } from "zod";
const id=z.string().regex(/^[a-f0-9]{24}$/);
export const identityRecord=z.object({id,owner_id:id,home_team_id:id,kind:z.enum(["PERSONAL","RECEPTION","SPECIALIST"]),status:z.enum(["DISABLED","ACTIVE","REVOKED"]),revision:z.number().int().nonnegative()}).strict();
export function identityTransition(raw:unknown, actor:unknown, target:unknown, ownerAuthorized:boolean){
 const a=identityRecord.parse(raw), u=id.parse(actor), s=z.enum(["ACTIVE","DISABLED","REVOKED"]).parse(target);
 if(!ownerAuthorized||u!==a.owner_id||a.status==="REVOKED"||a.status===s)throw Error("Denied");
 return {where:{id:a.id,owner_id:u,home_team_id:a.home_team_id,revision:a.revision,status:a.status},data:{status:s,revision:{increment:1}}};
}
