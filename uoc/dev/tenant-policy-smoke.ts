import assert from "node:assert/strict";
import { canSelectTenant, contactMutationScope, isTenantManager, leadScope } from "../../lib/tenant-policy";
import { signImpersonatedTeamId, verifyImpersonatedTeamId } from "../../lib/cookie-utils";

async function main() {
  const a = "a".repeat(24), b = "b".repeat(24), c = "c".repeat(24), d = "d".repeat(24);
  const member = { id: a, team_id: b, team_role: "MEMBER" };
  const owner = { ...member, team_role: "OWNER", is_account_admin: true };
  const platform = { ...member, team_role: "PLATFORM_ADMIN" };
  const foreign = { id: c, parent_id: d, status: "ACTIVE" };
  const child = { id: c, parent_id: b, status: "ACTIVE" };
  assert.equal(canSelectTenant(member, foreign), false);
  assert.equal(canSelectTenant(member, child), false);
  assert.equal(canSelectTenant(owner, foreign), false);
  assert.equal(canSelectTenant(owner, child), true);
  assert.equal(canSelectTenant(platform, foreign), true);
  assert.equal(canSelectTenant(platform, { ...foreign, status: "SUSPENDED" }), false);
  assert.equal(isTenantManager({ ...owner, team_role: "VIEWER" }), false);
  assert.deepEqual(leadScope({ teamId: b, userId: a, isAdmin: false }), { team_id: b, assigned_to: a });
  assert.equal(contactMutationScope({ teamId: b, userId: a, isAdmin: false }).team_id, b);
  assert.deepEqual(contactMutationScope({ teamId: b, userId: a, isAdmin: true }), { team_id: b });

  const prevNext = process.env.NEXTAUTH_SECRET, prevJwt = process.env.JWT_SECRET;
  try {
    delete process.env.NEXTAUTH_SECRET;
    delete process.env.JWT_SECRET;
    await assert.rejects(() => signImpersonatedTeamId(b, a));
    process.env.NEXTAUTH_SECRET = "synthetic-policy-test-secret-never-used-in-deployment";
    const token = await signImpersonatedTeamId(b, a);
    assert.equal(await verifyImpersonatedTeamId(token, a), b);
    assert.equal(await verifyImpersonatedTeamId(token, c), null);
    assert.equal(await verifyImpersonatedTeamId(token + "tamper", a), null);
    delete process.env.NEXTAUTH_SECRET;
    assert.equal(await verifyImpersonatedTeamId(token, a), null);
  } finally {
    if (prevNext === undefined) delete process.env.NEXTAUTH_SECRET; else process.env.NEXTAUTH_SECRET = prevNext;
    if (prevJwt === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = prevJwt;
  }
  console.log("Tenant policy and session-bound context cookie fixtures passed.");
}
main().catch(e => { console.error(e); process.exitCode = 1; });
