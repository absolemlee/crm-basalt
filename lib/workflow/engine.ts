import { createHash } from "node:crypto";
import { z } from "zod";
import { prismadb } from "@/lib/prisma";
import { ExecutionStatus } from "@prisma/client";
import { isObjectId } from "@/lib/tenant-policy";

// Safe deterministic subset. Legacy effect-producing or simulated action nodes
// are not registered executors and cannot report fabricated success.
const nodeId=z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/).refine(v=>!["__proto__","constructor","prototype"].includes(v));
const node=z.object({id:nodeId,type:z.enum(["trigger","condition","decision","delay"]),data:z.record(z.string(),z.unknown()).optional()}).passthrough();
const edge=z.object({source:nodeId,target:nodeId,sourceHandle:z.string().nullable().optional()}).passthrough();
const graphSchema=z.object({nodes:z.array(node).min(1).max(200),edges:z.array(edge).max(400)});
type Graph=z.infer<typeof graphSchema>;
type Node=z.infer<typeof node>;
const conditionSchema=z.object({
 field:z.string().regex(/^[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+){0,9}$/).max(200),
 operator:z.enum(["equals","not_equals","contains","not_contains","greater_than","less_than","greater_or_equal","less_or_equal","is_empty","is_not_empty","starts_with","ends_with"]),
 value:z.union([z.string().max(1000),z.number().finite(),z.boolean(),z.null()]).optional(),
}).passthrough();
const delaySchema=z.object({duration:z.number().finite().positive(),unit:z.enum(["minutes","hours","days"])}).passthrough();
const millis={minutes:60000,hours:3600000,days:86400000};
function graph(raw:unknown):Graph {
 const g=graphSchema.parse(raw), ids=new Set(g.nodes.map(n=>n.id));
 if(ids.size!==g.nodes.length||g.nodes.filter(n=>n.type==="trigger").length!==1)throw Error("Invalid graph");
 for(const e of g.edges)if(!ids.has(e.source)||!ids.has(e.target)||e.source===e.target)throw Error("Invalid edge");
 for(const n of g.nodes){
   const out=g.edges.filter(e=>e.source===n.id);
   if(n.type==="condition"||n.type==="decision"){
     conditionSchema.parse(n.data);
     if(out.length!==2||!out.some(e=>e.sourceHandle==="true")||!out.some(e=>e.sourceHandle==="false"))throw Error("Invalid condition branches");
   }
   if(n.type==="delay"){const d=delaySchema.parse(n.data);if(d.duration*millis[d.unit]>30*86400000)throw Error("Delay too long");}
   if(n.type==="trigger"&&g.edges.some(e=>e.target===n.id))throw Error("Invalid trigger");
 }
 // Kahn cycle check, including unreachable components.
 const degrees=new Map(g.nodes.map(n=>[n.id,0]));
 for(const e of g.edges)degrees.set(e.target,degrees.get(e.target)!+1);
 const pending=g.nodes.filter(n=>degrees.get(n.id)===0).map(n=>n.id);let visited=0;
 while(pending.length){const id=pending.shift()!;visited++;for(const e of g.edges.filter(e=>e.source===id)){const d=degrees.get(e.target)!-1;degrees.set(e.target,d);if(d===0)pending.push(e.target);}}
 if(visited!==g.nodes.length)throw Error("Cyclic graph");
 return g;
}
function condition(n:Node,trigger:unknown):boolean {
 const d=conditionSchema.parse(n.data);let value:unknown=trigger;
 for(const p of d.field.split(".")){
   if(["__proto__","constructor","prototype"].includes(p))throw Error("Unsafe condition");
   value=value!==null&&typeof value==="object"&&Object.hasOwn(value,p)?(value as Record<string,unknown>)[p]:undefined;
 }
 const expect=d.value;
 switch(d.operator){
   case "equals":return value===expect;
   case "not_equals":return value!==expect;
   case "is_empty":return value===undefined||value===null||value==="";
   case "is_not_empty":return value!==undefined&&value!==null&&value!=="";
   case "contains":return typeof value==="string"&&typeof expect==="string"&&value.includes(expect);
   case "not_contains":return typeof value==="string"&&typeof expect==="string"&&!value.includes(expect);
   case "starts_with":return typeof value==="string"&&typeof expect==="string"&&value.startsWith(expect);
   case "ends_with":return typeof value==="string"&&typeof expect==="string"&&value.endsWith(expect);
   case "greater_than":return typeof value==="number"&&typeof expect==="number"&&value>expect;
   case "less_than":return typeof value==="number"&&typeof expect==="number"&&value<expect;
   case "greater_or_equal":return typeof value==="number"&&typeof expect==="number"&&value>=expect;
   case "less_or_equal":return typeof value==="number"&&typeof expect==="number"&&value<=expect;
 }
}
type Step="continue"|"stop";
// One transaction per deterministic node. Checkpoint and visible execution
// history commit together; a crash cannot advance output without progress.
async function step(executionId:string, allowDue:boolean):Promise<Step>{
 return prismadb.$transaction(async(tx:any):Promise<Step>=>{
  const execution=await tx.crm_Workflow_Execution.findUnique({where:{id:executionId},include:{workflow:true}});
  if(!execution||execution.status!==ExecutionStatus.RUNNING||!execution.workflow)return "stop";
  const now=new Date();
  if(execution.scheduled_at&&(!allowDue||execution.scheduled_at>now))return "stop";
  const fail=async(reason:string):Promise<Step>=>{
    await tx.crm_Workflow_Execution.updateMany({where:{id:executionId,status:ExecutionStatus.RUNNING},data:{status:ExecutionStatus.FAILED,scheduled_at:null,error:reason,completedAt:now}});
    return "stop";
  };
  if(execution.workflow.status!=="ACTIVE"||!await tx.team.findFirst({where:{id:execution.workflow.team_id,status:"ACTIVE"},select:{id:true}}))return fail("Workflow inactive; review required");
  let g:Graph;
  try{g=graph({nodes:execution.workflow.nodes,edges:execution.workflow.edges});}catch{return fail("Unsupported or invalid workflow graph");}
  const digest=createHash("sha256").update(JSON.stringify([execution.workflow_id,execution.workflow.team_id,g,execution.trigger_data])).digest("hex");
  let cp=await tx.uocWorkflowCheckpoint.findUnique({where:{execution_id:executionId}});
  if(!cp){
    // Existing executions without a trustworthy checkpoint must never restart.
    if(execution.current_node||execution.scheduled_at||execution.completed_nodes.length||(Array.isArray(execution.step_logs)&&execution.step_logs.length))return fail("Legacy checkpoint review required");
    cp=await tx.uocWorkflowCheckpoint.create({data:{execution_id:executionId,team_id:execution.workflow.team_id,graph_hash:digest,pending:[g.nodes.find(n=>n.type==="trigger")!.id],completed:[],revision:0}});
  }
  if(cp.graph_hash!==digest||cp.team_id!==execution.workflow.team_id)return fail("Workflow changed; checkpoint review required");
  const queued:string[]=cp.pending, completed:string[]=cp.completed;
  if(!Array.isArray(queued)||!Array.isArray(completed)||completed.length>200||queued.length>200||new Set(completed).size!==completed.length||completed.some(id=>!g.nodes.some(n=>n.id===id))||queued.some(id=>!g.nodes.some(n=>n.id===id)||completed.includes(id)))return fail("Invalid checkpoint");
  if(!queued.length)return fail("Missing pending checkpoint");
  const current=queued[0], n=g.nodes.find(node=>node.id===current)!;
  let branch:string|undefined, schedule:Date|null=null;
  try{
   if(n.type==="condition"||n.type==="decision")branch=condition(n,execution.trigger_data)?"true":"false";
   if(n.type==="delay"){const d=delaySchema.parse(n.data);schedule=new Date(now.getTime()+d.duration*millis[d.unit]);}
  }catch{return fail("Invalid deterministic node");}
  const done=[...completed,current], pending=queued.slice(1);
  for(const e of g.edges.filter(e=>e.source===current&&(!branch||e.sourceHandle===branch))){
   if(!done.includes(e.target)&&!pending.includes(e.target))pending.push(e.target);
  }
  // A terminal delay still waits until its deadline, then completes on resume.
  const finished=!pending.length&&!schedule;
  const claim=await tx.uocWorkflowCheckpoint.updateMany({where:{execution_id:executionId,revision:cp.revision,graph_hash:digest},data:{pending,completed:done,revision:{increment:1}}});
  if(claim.count!==1)throw Error("Checkpoint claim lost");
  const prior=Array.isArray(execution.step_logs)?execution.step_logs.map((entry:any)=>entry?.status==="waiting"?{...entry,status:"completed",endTime:now.getTime()}:entry):[];
  const logs=[...prior,{nodeId:current,nodeType:n.type,label:n.type,status:schedule?"waiting":"completed",startTime:now.getTime(),endTime:now.getTime(),...(branch?{branch}:{})}];
  const changed=await tx.crm_Workflow_Execution.updateMany({where:{id:executionId,status:ExecutionStatus.RUNNING},data:{
    current_node:current,completed_nodes:done,step_logs:logs,scheduled_at:schedule??(finished?null:now),
    status:finished?ExecutionStatus.COMPLETED:ExecutionStatus.RUNNING,...(finished?{completedAt:now}:{})
  }});
  if(changed.count!==1)throw Error("Execution claim lost");
  return schedule||finished?"stop":"continue";
 });
}
async function advance(executionId:string,allowDue:boolean){
 if(!isObjectId(executionId))return;
 for(let i=0;i<201;i++){
   try{
    // A terminal delay has no pending nodes: finish only once due, with the
    // same graph integrity check and atomic execution/checkpoint transaction.
    if(allowDue){
      const done=await prismadb.$transaction(async(tx:any)=>{
        const e=await tx.crm_Workflow_Execution.findUnique({where:{id:executionId},include:{workflow:true}});
        if(!e||e.status!==ExecutionStatus.RUNNING||!e.workflow||!e.scheduled_at||e.scheduled_at>new Date())return false;
        const cp=await tx.uocWorkflowCheckpoint.findUnique({where:{execution_id:executionId}});
        if(!cp||cp.pending.length!==0)return false;
        let valid=false;
        try{const g=graph({nodes:e.workflow.nodes,edges:e.workflow.edges});valid=e.workflow.status==="ACTIVE"&&!!await tx.team.findFirst({where:{id:e.workflow.team_id,status:"ACTIVE"},select:{id:true}})&&cp.team_id===e.workflow.team_id&&cp.graph_hash===createHash("sha256").update(JSON.stringify([e.workflow_id,e.workflow.team_id,g,e.trigger_data])).digest("hex");}catch{/* fail closed */}
        const changed=await tx.crm_Workflow_Execution.updateMany({where:{id:executionId,status:ExecutionStatus.RUNNING,scheduled_at:e.scheduled_at},data:{status:valid?ExecutionStatus.COMPLETED:ExecutionStatus.FAILED,scheduled_at:null,completedAt:new Date(),step_logs:Array.isArray(e.step_logs)?e.step_logs.map((entry:any)=>entry?.status==="waiting"?{...entry,status:valid?"completed":"failed",endTime:Date.now()}:entry):[],...(valid?{}:{error:"Workflow changed; checkpoint review required"})}});
        return changed.count===1;
      });
      if(done)return;
    }
    if(await step(executionId,allowDue)!=="continue")return;
    allowDue=true;
   }catch{
    // A concurrent writer or transient database failure has not committed our
    // step. Leave the checkpoint intact for the next authorized invocation.
    return;
   }
 }
}
export async function runWorkflowEngine(workflowExecutionId:string){await advance(workflowExecutionId,true);}
export async function resumeWorkflowExecution(executionId:string){await advance(executionId,true);}
