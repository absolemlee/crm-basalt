import { PrismaClient } from "@prisma/client";
import assert from "node:assert/strict";
import { applyTenantScope } from "../../lib/tenant-db-policy";
import { randomBytes } from "node:crypto";
const db=new PrismaClient();
const suffix=()=>randomBytes(8).toString("hex");
async function main(){
 assert.match(process.env.DATABASE_URL||'',/^mongodb:\/\/mongo:27017\/uoc_dev\?replicaSet=uocdev$/);
 const teamA=await db.team.create({data:{name:"Synthetic DB A",slug:"db-a-"+suffix()}});
 const teamB=await db.team.create({data:{name:"Synthetic DB B",slug:"db-b-"+suffix()}});
 const own=await db.crm_Leads.create({data:{lastName:"Synthetic own",team_id:teamA.id}});
 const foreign=await db.crm_Leads.create({data:{lastName:"Synthetic foreign",team_id:teamB.id}});
 const scoped=db.$extends({query:{$allModels:{async $allOperations({model,operation,args,query}){return query(applyTenantScope(model,operation,args,teamA.id));}}}});
 assert.equal((await scoped.crm_Leads.findUnique({where:{id:own.id}}))?.id,own.id);
 assert.equal(await scoped.crm_Leads.findUnique({where:{id:foreign.id}}),null);
 assert.equal(await scoped.crm_Leads.findFirst({where:{team_id:teamB.id}}),null);
 assert.equal(await scoped.crm_Leads.count({where:{team_id:teamB.id}}),0);
 await assert.rejects(()=>scoped.crm_Leads.update({where:{id:foreign.id},data:{lastName:"Denied"}}));
 await assert.rejects(()=>scoped.crm_Leads.delete({where:{id:foreign.id}}));
 await assert.rejects(()=>scoped.crm_Leads.update({where:{id:own.id},data:{team_id:teamB.id}}));
 await assert.rejects(()=>scoped.crm_Leads.create({data:{lastName:"Denied create",team_id:teamB.id}}));
 const created=await scoped.crm_Leads.create({data:{lastName:"Scoped create"}});
 assert.equal(created.team_id,teamA.id);
 assert.equal((await scoped.crm_Leads.update({where:{id:own.id},data:{lastName:"Allowed update"}})).lastName,"Allowed update");
 assert.equal((await db.crm_Leads.findUnique({where:{id:foreign.id}}))?.lastName,"Synthetic foreign");
 console.log("Actual Mongo scoped unique reads/writes, intersection, create ownership and denial fixtures passed.");
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
