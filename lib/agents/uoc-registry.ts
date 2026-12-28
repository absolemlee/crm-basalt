import { z } from "zod";
const echo=z.object({text:z.string().max(1000)}).strict();
const registry=Object.freeze({
  "synthetic.echo@1":Object.freeze({risk:"LOW",sideEffect:"NONE",approval:"NONE",input:echo,output:echo}),
  "synthetic.reviewed.echo@1":Object.freeze({risk:"LOW",sideEffect:"NONE",approval:"HUMAN",input:echo,output:echo}),
} as const);
export function resolveCapability(name:string,version:number){
 const key=name+"@"+version;
 if(!Object.prototype.hasOwnProperty.call(registry,key))throw Error("Unknown capability");
 return registry[key as keyof typeof registry];
}
