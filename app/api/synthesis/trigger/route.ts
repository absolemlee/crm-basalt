import { NextResponse } from "next/server";

// A shared secret in the pre-authorization request hook was not proof of a committed,
// tenant-authorized mutation. Quarantine until a server-side, post-commit event
// with validated tenant and entity provenance can be consumed safely.
export async function POST() {
    return NextResponse.json({ error: "Legacy synthesis trigger is unavailable" }, { status: 410 });
}
