import { NextResponse } from "next/server";

// Disabled until a verified provider/tenant binding and safe processing path exist.
// Do not acknowledge unverified events as accepted or perform outbound side effects.
export async function POST() {
    return NextResponse.json({ error: "Inbound integration unavailable pending authorization review" }, { status: 410 });
}
