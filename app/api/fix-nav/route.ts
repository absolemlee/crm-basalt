import { NextResponse } from "next/server";

// Legacy debug endpoint could wipe every tenant's navigation with an anonymous GET.
// Use the tenant-scoped navigation settings flow instead; no global reset endpoint.
export async function GET() {
    return NextResponse.json({ error: "Global navigation reset is unavailable" }, { status: 410 });
}
