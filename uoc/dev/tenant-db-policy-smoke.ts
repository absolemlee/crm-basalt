import assert from "node:assert/strict";
import { applyTenantScope, isTenantModel, TENANT_MODEL_RELATIONS } from "../../lib/tenant-db-policy";
const a="a".repeat(24),b="b".repeat(24),id="c".repeat(24);
// Independent reviewed inventory: additions and removals require explicit review.
const expectedModels = [
 "ApprovalProcess","ApprovalRequest","Boards","CustomModelRequest","CustomObjectDefinition","CustomRecord","CustomRole","Documents","Form","FormSubmission","Invoices","KnowledgeArticle","KnowledgeCategory","NavigationConfig","Notification","PageLayout","RolePermission","RoutingConfig","SLA_Policy","Tasks","TeamAiConfig","TeamCaptchaConfig","TeamEmailConfig","TeamSmsConfig","ValidationRule","UocInteraction","UocReceptionBinding","UocReceptionReceipt","crm_Accounts","crm_Accounts_Tasks","crm_Agentic_Actions","crm_Cases","crm_Contacts","crm_Contracts","crm_CustomWidget","crm_Document_Chunks","crm_Entitlement","crm_Lead_Pools","crm_Leads","crm_Message_Portal","crm_Opportunities","crm_Outreach_Campaigns","crm_Products","crm_Quotes","crm_Workflow"
];
assert.equal(expectedModels.length,45);
assert.deepEqual(Object.keys(TENANT_MODEL_RELATIONS).sort(),expectedModels.sort());
for(const model of ["UocInteraction","UocReceptionBinding","UocReceptionReceipt"]){
 assert.equal(isTenantModel(model),true);
 assert.equal(TENANT_MODEL_RELATIONS[model],"");
 for(const operation of ["findUnique","findUniqueOrThrow","findFirst","findFirstOrThrow","findMany","count","aggregate","groupBy","delete","deleteMany"]){
  assert.deepEqual(applyTenantScope(model,operation,{where:{id,team_id:b}},a).where,{id,team_id:b,AND:[{team_id:a}]});
 }
 assert.deepEqual(applyTenantScope(model,"findMany",{where:{AND:{team_id:b}}},a).where.AND,[{team_id:b},{team_id:a}]);
 assert.equal(applyTenantScope(model,"create",{data:{}},a).data.team_id,a);
 assert.equal(applyTenantScope(model,"createMany",{data:[{},{}]},a).data[1].team_id,a);
 assert.throws(()=>applyTenantScope(model,"create",{data:{team_id:b}},a));
 assert.throws(()=>applyTenantScope(model,"createMany",{data:[{}, {team_id:b}]},a));
 for(const operation of ["update","updateMany"]){
  assert.deepEqual(applyTenantScope(model,operation,{where:{id},data:{}},a).where,{id,AND:[{team_id:a}]});
  for(const team_id of [b,null,{set:b}])assert.throws(()=>applyTenantScope(model,operation,{where:{id},data:{team_id}},a));
 }
 assert.throws(()=>applyTenantScope(model,"upsert",{where:{id},create:{team_id:b},update:{}},a));
 assert.throws(()=>applyTenantScope(model,"upsert",{where:{id},create:{},update:{team_id:b}},a));
 const upsert=applyTenantScope(model,"upsert",{where:{id},create:{},update:{}},a);
 assert.equal(upsert.create.team_id,a);
 assert.deepEqual(upsert.where,{id,AND:[{team_id:a}]});
 for(const operation of ["findRaw","aggregateRaw"])assert.throws(()=>applyTenantScope(model,operation,{},a));
 assert.throws(()=>applyTenantScope(model,"findMany",{},"invalid"));
}
assert.equal(isTenantModel("Users"),false);
const unique=applyTenantScope("crm_Leads","findUnique",{where:{id,team_id:b}},a);
assert.deepEqual(unique.where,{id,team_id:b,AND:[{team_id:a}]});
assert.deepEqual(applyTenantScope("crm_Leads","findMany",{where:{AND:{status:"NEW"}}},a).where.AND,[{status:"NEW"},{team_id:a}]);
assert.deepEqual(applyTenantScope("crm_Leads","groupBy",{by:["status"]},a).where,{AND:[{team_id:a}]});
assert.equal(applyTenantScope("crm_Leads","create",{data:{lastName:"Test"}},a).data.team_id,a);
assert.equal(applyTenantScope("crm_Leads","create",{data:{assigned_team:{connect:{id:a}}}},a).data.assigned_team.connect.id,a);
assert.throws(()=>applyTenantScope("crm_Leads","create",{data:{team_id:b}},a));
assert.throws(()=>applyTenantScope("crm_Leads","update",{where:{id},data:{team_id:{set:b}}},a));
assert.throws(()=>applyTenantScope("crm_Leads","update",{where:{id},data:{assigned_team:{disconnect:true}}},a));
assert.throws(()=>applyTenantScope("crm_Leads","updateMany",{where:{},data:{team_id:null}},a));
assert.throws(()=>applyTenantScope("crm_Leads","upsert",{where:{id},create:{team_id:b},update:{}},a));
assert.throws(()=>applyTenantScope("crm_Leads","findRaw",{},a));
assert.equal(applyTenantScope("crm_Leads","createMany",{data:[{lastName:"One"},{lastName:"Two"}]},a).data[1].team_id,a);
console.log("Tenant database scope, unique filters, ownership and raw-query policy fixtures passed.");
