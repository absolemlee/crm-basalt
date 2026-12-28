import { NextResponse } from "next/server";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { isObjectId } from "@/lib/tenant-policy";
import { prismadb } from "@/lib/prisma";

type Params = { params: Promise<{ campaignId: string }> };

/**
 * GET /api/crm/campaigns/[campaignId]/contacts
 *
 * Returns all outreach items for a campaign with their associated
 * agentic actions and opportunity data for the progress tracker UI.
 */
export async function GET(_req: Request, { params }: Params) {
  try {
    const actor = await getCurrentUserTeamId();
    if (!actor) {
      return new NextResponse("Unauthorized", { status: 401 });
    }

    const { campaignId } = await params;
    if (!actor.teamId) return new NextResponse("Forbidden", { status: 403 });
    if (!isObjectId(campaignId)) return new NextResponse("Invalid campaign ID", { status: 400 });
    const teamId = actor.teamId;
    const campaign = await prismadb.crm_Outreach_Campaigns.findFirst({
      where: {
        id: campaignId, team_id: teamId,
        ...(actor.isAdmin ? {} : { OR: [{ user: actor.userId }, { assigned_users: { has: actor.userId } }] }),
      },
      select: { id: true },
    });
    if (!campaign) return new NextResponse("Campaign not found", { status: 404 });

    // Fetch all outreach items for this campaign
    const candidateItems = await prismadb.crm_Outreach_Items.findMany({
      where: { campaign: campaign.id },
      orderBy: { sentAt: "desc" },
      select: {
        id: true,
        lead: true,
        status: true,
        subject: true,
        body_text: true,
        body_html: true,
        candidate_email: true,
        candidate_name: true,
        candidate_company: true,
        candidate_job_title: true,
        sentAt: true,
        openedAt: true,
        repliedAt: true,
        reply_sentiment: true,
        reply_snippet: true,
        followup_count: true,
        unsubscribed_at: true,
        account_id: true,
        contact_id: true,
        error_message: true,
        createdAt: true,
      },
    });

    // Legacy outreach records can point across tenants. Exclude any record
    // whose optional referenced IDs do not resolve inside the authorized team.
    const linkedIds = (key: string) => Array.from(new Set<string>(candidateItems.map((item: any) => item[key]).filter(isObjectId)));
    const [validLeads, validContacts, validAccounts] = await Promise.all([
      prismadb.crm_Leads.findMany({ where: { id: { in: linkedIds("lead") }, team_id: teamId }, select: { id: true } }),
      prismadb.crm_Contacts.findMany({ where: { id: { in: linkedIds("contact_id") }, team_id: teamId }, select: { id: true } }),
      prismadb.crm_Accounts.findMany({ where: { id: { in: linkedIds("account_id") }, team_id: teamId }, select: { id: true } }),
    ]);
    const idSet = (rows: { id: string }[]) => new Set(rows.map(row => row.id));
    const leadSet = idSet(validLeads), contactSet = idSet(validContacts), accountSet = idSet(validAccounts);
    const outreachItems = candidateItems.filter((item: any) =>
      (!item.lead || leadSet.has(item.lead)) &&
      (!item.contact_id || contactSet.has(item.contact_id)) &&
      (!item.account_id || accountSet.has(item.account_id))
    );

    // Get lead IDs to lookup opportunities and actions
    const leadIds = outreachItems
      .map((i: any) => i.lead)
      .filter(Boolean) as string[];

    // Fetch opportunities linked to these leads
    const opportunities = leadIds.length > 0
      ? await prismadb.crm_Opportunities.findMany({
          where: { lead_id: { in: leadIds }, team_id: teamId },
          select: { id: true, name: true, status: true, lead_id: true },
        })
      : [];

    const oppByLead = new Map(
      opportunities.map((o: any) => [o.lead_id, o])
    );

    // Fetch agentic actions for these contacts
    const contactIds = outreachItems
      .map((i: any) => i.contact_id)
      .filter(Boolean) as string[];

    const accountIds = outreachItems
      .map((i: any) => i.account_id)
      .filter(Boolean) as string[];

    // Fetch account names for items without candidate_name
    const accounts = accountIds.length > 0
      ? await prismadb.crm_Accounts.findMany({
          where: { id: { in: accountIds }, team_id: teamId },
          select: { id: true, name: true },
        })
      : [];
    const accountNameById = new Map(
      accounts.map((a: any) => [a.id, a.name])
    );

    const actions =
      contactIds.length > 0 || accountIds.length > 0
        ? await prismadb.crm_Agentic_Actions.findMany({
            where: {
              team_id: teamId,
              campaign_id: campaign.id,
              OR: [{ contact_id: { in: contactIds } }, { account_id: { in: accountIds } }],
              status: { in: ["PROPOSED", "EXECUTED", "REJECTED"] },
            },
            orderBy: { createdAt: "desc" },
            select: {
              id: true,
              action_type: true,
              status: true,
              reasoning: true,
              requires_human: true,
              payload: true,
              createdAt: true,
              contact_id: true,
              account_id: true,
            },
          })
        : [];

    // Group actions by contact
    const actionsByContact = new Map<string, typeof actions>();
    for (const action of actions) {
      const key = action.contact_id || action.account_id || "";
      if (!actionsByContact.has(key)) actionsByContact.set(key, []);
      actionsByContact.get(key)!.push(action);
    }

    // Combine data
    const items = outreachItems.map((item: any) => ({
      ...item,
      account_name: item.account_id ? accountNameById.get(item.account_id) || null : null,
      opportunity: item.lead ? oppByLead.get(item.lead) || null : null,
      pendingActions:
        actionsByContact.get(item.contact_id || "") ||
        actionsByContact.get(item.account_id || "") ||
        [],
    }));

    return NextResponse.json({ items });
  } catch (error: any) {
    console.error("[CAMPAIGN_CONTACTS_GET]", error?.message);
    return new NextResponse("Internal Error", { status: 500 });
  }
}
