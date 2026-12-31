import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { browserCampaignActor, campaignError, problem, type DB } from "@/lib/campaign-policy";
import { readInteractionSource } from "@/lib/interactions/source-adapters";

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
export async function GET(req: Request) {
    try {
        const actor = await browserCampaignActor(req, false);
        // An explicit known source ID is required. No arbitrary filter, tenant argument or provider ID discovery.
        const params = new URL(req.url).searchParams;
        if (Array.from(params.keys()).length !== 2 || params.getAll("kind").length !== 1 || params.getAll("id").length !== 1) {
            return problem(400, "One interaction source kind and ID required");
        }
        const data = await prismadb.$transaction(async (db: DB) => readInteractionSource(db, actor, params.get("kind"), params.get("id")));
        return NextResponse.json(data, { headers });
    } catch (e) {
        const response = campaignError(e);
        for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
        return response;
    }
}
