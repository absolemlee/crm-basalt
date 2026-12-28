import { NextResponse } from "next/server";
import { requireCronAuth } from "@/lib/api-auth-guard";
import { campaignBatch } from "@/lib/outbound-delivery";
export const maxDuration = 60;
export async function GET(req: Request) {
    const authorized = requireCronAuth(req);
    if (authorized instanceof Response) return authorized;
    try { return NextResponse.json({ success: true, ...await campaignBatch("followup") }); }
    catch { return NextResponse.json({ error: "Follow-up processing failed" }, { status: 503 }); }
}
