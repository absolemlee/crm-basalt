import { z } from "zod";
const echo=z.object({text:z.string().max(1000)}).strict();
// Agent context is explicitly read-only, case-bound, metadata-only and bounded.
const conversationInput=z.object({limit:z.number().int().min(1).max(20)}).strict();
const conversationItem=z.object({
  channel:z.enum(["WEB"]),
  direction:z.enum(["INBOUND"]),
  source_kind:z.enum(["MAMEYAL_RECEPTION"]),
  occurred_at:z.iso.datetime(),
}).strict();
const conversationOutput=z.object({items:z.array(conversationItem).max(20)}).strict();
const registry=Object.freeze({
  "conversation.metadata.read@1":Object.freeze({risk:"LOW",sideEffect:"NONE",approval:"NONE",input:conversationInput,output:conversationOutput}),
  "synthetic.echo@1":Object.freeze({risk:"LOW",sideEffect:"NONE",approval:"NONE",input:echo,output:echo}),
  "synthetic.reviewed.echo@1":Object.freeze({risk:"LOW",sideEffect:"NONE",approval:"HUMAN",input:echo,output:echo}),
} as const);
export function resolveCapability(name:string,version:number){
 const key=name+"@"+version;
 if(!Object.prototype.hasOwnProperty.call(registry,key))throw Error("Unknown capability");
 return registry[key as keyof typeof registry];
}

