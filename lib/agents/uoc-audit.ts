import { z } from "zod";
const id=z.string().regex(/^[a-f0-9]{24}$/);
const event=z.object({agent_id:id,actor_id:id,team_id:id,resource_id:id,capability:z.string().regex(/^[a-z][a-z0-9.]{0,79}$/),version:z.number().int().positive(),decision:z.enum(["DENIED","AUTHORIZED","APPROVED","STARTED","SUCCEEDED","FAILED","UNCERTAIN"]),correlation_id:z.string().uuid(),at:z.date()}).strict();
export function auditEvent(raw:unknown){return event.parse(raw);}
