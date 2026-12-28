import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { mailboxBrowserActor } from "@/lib/mailbox-connection";
import { isObjectId } from "@/lib/tenant-policy";
import { dispatchDelivery } from "@/lib/outbound-delivery";

export async function POST(req: Request, props: { params: Promise<{ leadId: string }> }) {
    try {
        const actor = await mailboxBrowserActor();
        if (!actor) return new NextResponse("Unauthorized", { status: 401 });
        const { leadId } = await props.params;
        if (!isObjectId(leadId)) return new NextResponse("Invalid lead", { status: 400 });
        const body = await req.json().catch(()=>null);
        if (!body || body.test || body.meetingLinkOverride || body.promptOverride) return NextResponse.json({ message: "Use the approved campaign content; test delivery and request overrides require a reviewed preview workflow" }, { status: 409 });
        if (body.campaignId && !isObjectId(body.campaignId) || body.itemId && !isObjectId(body.itemId)) return new NextResponse("Invalid campaign item", { status: 400 });
        const items = await prismadb.crm_Outreach_Items.findMany({ where: { lead: leadId, channel: "EMAIL", status: { in: ["SENT","DELIVERED","OPENED","CLICKED"] },
            ...(body.campaignId ? { campaign: body.campaignId } : {}), ...(body.itemId ? { id: body.itemId } : {}),
            assigned_campaign: { is: { team_id: actor.teamId, status: { in: ["ACTIVE","COMPLETED"] }, followup_enabled: true,
                ...(actor.isAdmin ? {} : { OR: [{ user: actor.userId }, { assigned_users: { has: actor.userId } }] }) } } }, select: { id: true, campaign: true }, take: 2 });
        if (items.length !== 1) return NextResponse.json({ message: "Exactly one authorized campaign item is required" }, { status: 409 });
        const result = await dispatchDelivery({ actor, itemId: items[0].id, campaignId: items[0].campaign, leadId, kind: "followup" });
        return result.status === "sent" ? NextResponse.json(result) : NextResponse.json({ message: result.status === "review" ? "Delivery requires reconciliation" : "Follow-up unavailable, already claimed or not due" }, { status: 409 });
    } catch { return NextResponse.json({ message: "Follow-up failed" }, { status: 503 }); }
}
