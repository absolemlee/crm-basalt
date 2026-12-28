import { NextResponse } from "next/server";
import { mailboxBrowserActor, mailboxOrigin } from "@/lib/mailbox-connection";
import { parseManualBatch, runManualBatch } from "@/lib/manual-outreach";

export async function POST(req: Request) {
    try {
        const actor = await mailboxBrowserActor();
        if (!actor) return NextResponse.json({message:"Unauthorized"},{status:401});
        const origin = req.headers.get("origin");
        if (req.headers.get("sec-fetch-site") === "cross-site" || (origin && origin !== mailboxOrigin()))
            return NextResponse.json({message:"Cross-origin delivery denied"},{status:403});
        const contentType = req.headers.get("content-type") || "";
        if (!contentType.toLowerCase().startsWith("application/json")) return NextResponse.json({message:"JSON required"},{status:415});
        const raw = await req.text();
        if (raw.length > 512*1024) return NextResponse.json({message:"Request too large"},{status:413});
        const batch = parseManualBatch(JSON.parse(raw));
        if (!batch) return NextResponse.json({message:"An active campaign and stored CRM lead IDs are required. Personal, test and client-generated delivery require verified review."},{status:409});
        const result = await runManualBatch(actor,batch);
        return result ? NextResponse.json(result) : NextResponse.json({message:"Campaign or lead unavailable"},{status:403});
    } catch { return NextResponse.json({message:"Delivery unavailable"},{status:503}); }
}
