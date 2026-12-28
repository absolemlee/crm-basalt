import { NextResponse } from "next/server";
import { authenticateSns, processVerifiedSns, SnsError } from "@/lib/sns-inbound";
export async function POST(req: Request) {
    try {
        const event = await authenticateSns(req, "ses");
        return NextResponse.json(await processVerifiedSns(event), { status: 200 });
    } catch (err) {
        return NextResponse.json({ error: "Inbound notification rejected" }, { status: err instanceof SnsError ? err.status : 503 });
    }
}
