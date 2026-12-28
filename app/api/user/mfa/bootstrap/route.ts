import { getServerSession } from "next-auth";
import { bootstrapAuthOptions } from "@/lib/auth";
import { NextResponse } from "next/server";
export async function GET() {
    const session = await getServerSession(bootstrapAuthOptions);
    const headers = { "Cache-Control": "no-store" };
    if (!session?.user?.id) return NextResponse.json({ required: false }, { status: 401, headers });
    return NextResponse.json({ required: (session as any).uocBootstrap === true, needsPassword: session.user.mustChangePassword === true }, { headers });
}
