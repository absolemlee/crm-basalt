import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prismadb } from "@/lib/prisma";
import { canonicalEmail } from "@/lib/session-policy";

export async function GET(_req: Request, props: { params: Promise<{ token: string }> }) {
    const { token } = await props.params;
    if (!/^[A-Za-z0-9_-]{16,200}$/.test(token)) return new NextResponse("Invalid unsubscribe link", { status: 400 });
    try {
        const success = await prismadb.$transaction(async (db: Prisma.TransactionClient) => {
            const items = await db.crm_Outreach_Items.findMany({ where: { unsubscribe_token: token, channel: "EMAIL" },
                select: { id: true, lead: true, contact_id: true, campaign: true, candidate_email: true, unsubscribed_at: true,
                    assigned_campaign: { select: { team_id: true } } }, take: 2 });
            if (items.length !== 1 || !items[0].assigned_campaign?.team_id) return false;
            const item = items[0], teamId = item.assigned_campaign!.team_id!;
            if (item.unsubscribed_at) return true;
            const changed = await db.crm_Outreach_Items.updateMany({ where: { id: item.id, campaign: item.campaign, unsubscribe_token: token,
                assigned_campaign: { is: { team_id: teamId } }, OR: [{ unsubscribed_at: null }, { unsubscribed_at: { isSet: false } }] },
                data: { unsubscribed_at: new Date(), status: "SKIPPED" } });
            if (changed.count !== 1) return false;
            const lead = item.lead ? await db.crm_Leads.findFirst({ where: { id: item.lead, team_id: teamId }, select: { id: true, email: true } }) : null;
            const contact = item.contact_id ? await db.crm_Contacts.findFirst({ where: { id: item.contact_id, team_id: teamId }, select: { id: true,email: true } }) : null;
            const recipient = canonicalEmail(item.candidate_email || lead?.email || contact?.email);
            if (recipient && (!item.lead || lead) && (!item.contact_id || contact)) {
                if (lead && canonicalEmail(lead.email) === recipient) await db.crm_Leads.updateMany({ where: { id: lead.id, team_id: teamId, email: lead.email }, data: { outreach_status: "UNSUBSCRIBED", opt_out: true } });
                if (contact && canonicalEmail(contact.email) === recipient) await db.crm_Contacts.updateMany({ where: { id: contact.id, team_id: teamId, email: contact.email }, data: { email_unsubscribed: true, opt_out: true } });
                // Candidate-only recipients may suppress same-tenant records, never globally.
                if (!item.lead && !item.contact_id) await db.crm_Contacts.updateMany({ where: { team_id: teamId, email: recipient }, data: { email_unsubscribed: true, opt_out: true } });
            }
            await db.systemActivity.create({ data: { team_id: teamId, action: "OUTREACH_UNSUBSCRIBED", resource: item.id } });
            return true;
        });
        return new NextResponse(success ? "You have been unsubscribed." : "Unsubscribe link unavailable.", { status: success ? 200 : 404, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });
    } catch { return new NextResponse("Unable to process unsubscribe request", { status: 503 }); }
}
