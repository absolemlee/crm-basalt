import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { browserCampaignActor, campaignError } from "@/lib/campaign-policy";
import { authorizedLead } from "@/lib/lead-conversion";

export async function DELETE(req: Request, {params}: {params: Promise<{leadId:string}>}) {
    try {
        const actor=await browserCampaignActor(req);
        const {leadId}=await params;
        await authorizedLead(prismadb,actor,leadId);
        // Consent, activity, delivery, and related records require a reviewed retention workflow.
        // Do not erase a lead or its history or imply that a deletion has occurred.
        return NextResponse.json({message:"Lead deletion requires retention-safe review; no records deleted"}, {status:409});
    } catch(e) { return campaignError(e); }
}
