import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getAccountHierarchy } from "@/actions/crm/get-account-hierarchy";
import { isObjectId } from "@/lib/tenant-policy";

export async function GET(req: Request, props: { params: Promise<{ accountId: string }> }) {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { accountId } = await props.params;
    if (!isObjectId(accountId)) return NextResponse.json({ error: "Invalid account ID" }, { status: 400 });
    try {
        const hierarchy = await getAccountHierarchy(accountId);
        if (!hierarchy) return NextResponse.json({ error: "Account not found" }, { status: 404 });
        return NextResponse.json(hierarchy, { headers: { "Cache-Control": "no-store" } });
    } catch {
        return NextResponse.json({ error: "Hierarchy unavailable" }, { status: 500 });
    }
}
