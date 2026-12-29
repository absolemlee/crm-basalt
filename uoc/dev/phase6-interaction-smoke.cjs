const assert=require('node:assert/strict');
const {PrismaClient}=require('@prisma/client');
const db=new PrismaClient();
async function main(){
 assert.equal(process.env.DATABASE_URL,'mongodb://mongo:27017/uoc_dev?replicaSet=uocdev');
 const receipts=await db.uocReceptionReceipt.findMany();
 assert.equal(receipts.length,3,'Expected three committed synthetic reception receipts');
 const events=await db.uocInteraction.findMany();
 assert.equal(events.length,receipts.length,'No duplicate or denied interaction may persist');
 for(const r of receipts){
  const e=events.find(x=>x.source_record_id===r.id);
  assert.ok(e);assert.equal(e.team_id,r.team_id);assert.equal(e.agent_id,r.agent_id);
  assert.equal(e.case_id,r.case_id);assert.equal(e.channel,'WEB');assert.equal(e.direction,'INBOUND');
  assert.equal(e.source_kind,'MAMEYAL_RECEPTION');assert.equal(e.occurred_at.getTime(),r.approved_at.getTime());
  assert.ok(!Object.hasOwn(e,'body'));assert.ok(!Object.hasOwn(e,'subject_ref'));
  assert.equal(await db.uocInteraction.count({where:{team_id:{not:r.team_id},source_record_id:r.id}}),0);
  const {id,createdAt,...data}=e;
  await assert.rejects(db.uocInteraction.create({data}),err=>err.code==='P2002');
 }
 console.log('Phase 6 initial PASS: atomic reception metadata, tenant provenance, no content duplication, retry uniqueness');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
