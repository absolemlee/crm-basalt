import "server-only";
import { prismadb } from "@/lib/prisma";
import { getCurrentUserTeamId, type TeamContext } from "@/lib/team-utils";
import { isObjectId } from "@/lib/tenant-policy";

export type AccountHierarchyNode = {
    id: string;
    name: string;
    type: string | null;
    industry: string | null;
    status: string | null;
    childCount: number;
    children: AccountHierarchyNode[];
};

const accountScope = (actor: TeamContext) => ({
    team_id: actor.teamId,
    ...(actor.isAdmin && !["MEMBER", "VIEWER"].includes(actor.teamRole) ? {} : { assigned_to: actor.userId }),
});

/** Read only. Called by an authenticated API route, never bundled into clients
 * or exposed as an arbitrary server-action mutation. */
export async function getAccountHierarchy(accountId: string): Promise<{
    root: AccountHierarchyNode;
    currentAccountId: string;
} | null> {
    if (!isObjectId(accountId)) return null;
    const actor = await getCurrentUserTeamId();
    if (!actor?.teamId) return null;
    const scope = accountScope(actor);
    let rootId = accountId;
    const seen = new Set<string>();
    for (let depth = 0; depth < 10; depth++) {
        if (seen.has(rootId)) return null;
        seen.add(rootId);
        const account = await prismadb.crm_Accounts.findFirst({
            where: { id: rootId, ...scope }, select: { parent_account_id: true },
        });
        if (!account) return null;
        if (!isObjectId(account.parent_account_id)) break;
        const parent = await prismadb.crm_Accounts.findFirst({
            where: { id: account.parent_account_id, ...scope }, select: { id: true },
        });
        if (!parent) break;
        rootId = parent.id;
    }
    const tree = await buildAccountTree(rootId, scope, new Set<string>(), { remaining: 250 });
    return tree ? { root: tree, currentAccountId: accountId } : null;
}

async function buildAccountTree(accountId: string, scope: ReturnType<typeof accountScope>,
    seen: Set<string>, budget: { remaining: number }, depth = 0): Promise<AccountHierarchyNode | null> {
    if (depth > 5 || budget.remaining <= 0 || seen.has(accountId)) return null;
    seen.add(accountId);
    budget.remaining--;
    const account = await prismadb.crm_Accounts.findFirst({
        where: { id: accountId, ...scope },
        select: { id: true, name: true, type: true, status: true, industry_type: { select: { name: true } } },
    });
    if (!account) return null;
    // Filter every edge and descendant explicitly: nested Prisma reads alone
    // must not be relied on for authorization.
    const childRows = await prismadb.crm_Accounts.findMany({ where: { parent_account_id: accountId, ...scope },
        select: { id: true }, take: 50, orderBy: { id: "asc" } });
    const children: AccountHierarchyNode[] = [];
    for (const child of childRows) {
        if (budget.remaining <= 0) break;
        const childNode = await buildAccountTree(child.id, scope, seen, budget, depth + 1);
        if (childNode) children.push(childNode);
    }
    return { id: account.id, name: account.name, type: account.type, status: account.status,
        industry: account.industry_type?.name || null, childCount: children.length, children };
}
// The previous unused setAccountParent export had no authorized write path.
// Parent linkage is intentionally not exposed from this read module.
