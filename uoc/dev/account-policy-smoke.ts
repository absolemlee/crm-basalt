import assert from "node:assert/strict";
import { canManageAccount, canReadAccount, canAssignAccountRole, canManageAccounts, type AccountActor } from "../../lib/account-policy";
const actor = (effectiveRole: string, platform = false): AccountActor => ({ id: "actor", team_id: "A", effectiveTeamId: "A", effectiveRole, team_role: effectiveRole, platform, session_version: 1 });
const user = (role = "MEMBER", team_id = "A") => ({ id: "target", team_role: role, team_id });
for (const role of ["VIEWER", "MEMBER"]) {
    assert.equal(canManageAccounts(actor(role)), false);
    assert.equal(canManageAccount(actor(role), user()), false);
    assert.equal(canReadAccount(actor(role), user()), false);
    assert.equal(canReadAccount(actor(role), { ...user(), id: "actor" }), true);
    assert.equal(canManageAccounts({ ...actor(role), is_admin: true }), false);
}
assert.equal(canManageAccount(actor("ADMIN"), user()), true);
assert.equal(canManageAccount(actor("ADMIN"), user("OWNER")), false);
assert.equal(canManageAccount(actor("ADMIN"), user("PLATFORM_ADMIN")), false);
assert.equal(canManageAccount(actor("ADMIN"), user("MEMBER", "B")), false);
assert.equal(canManageAccount(actor("ADMIN"), {...user(),is_admin:true}), false);
assert.equal(canManageAccount(actor("ADMIN"), {...user(),id:"actor"}), false);
assert.equal(canManageAccount(actor("OWNER"), user("ADMIN")), true);
assert.equal(canManageAccount(actor("OWNER"), user("MEMBER", "B")), false);
assert.equal(canManageAccount(actor("PLATFORM_ADMIN", true), user("MEMBER", "B")), true);
assert.equal(canManageAccount(actor("PLATFORM_ADMIN", true), user("PLATFORM_ADMIN")), false);
assert.equal(canManageAccounts({...actor("ADMIN"),effectiveTeamId:null}),false);
assert.equal(canAssignAccountRole(actor("ADMIN"),"ADMIN"),false);
assert.equal(canAssignAccountRole(actor("ADMIN"),"MEMBER"),true);
assert.equal(canAssignAccountRole(actor("OWNER"),"PLATFORM_ADMIN"),false);
assert.equal(canAssignAccountRole(actor("PLATFORM_ADMIN",true),"PLATFORM_ADMIN"),false);
assert.equal(canAssignAccountRole(actor("PLATFORM_ADMIN",true),"OWNER"),true);
assert.equal(canAssignAccountRole(actor("OWNER"),"constructor"),false);
console.log("Account access hierarchy, self, explicit platform, tenant and role allowlist policy passed.");
