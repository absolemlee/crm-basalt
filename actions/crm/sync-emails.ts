import { getGmailClientForUser } from "@/lib/gmail";
import { getGraphClient } from "@/lib/microsoft";
import { verifyMailboxActor, applyMailboxReply, applyMailboxSentiment, type MailboxActor } from "@/lib/mailbox-sync";
import { analyzeReplySentiment } from "@/actions/crm/analyze-sentiment";
import { systemLogger } from "@/lib/logger";

/**
 * Syncs Gmail for a specific user
 */
export async function syncGmailForUser(scope: MailboxActor, days: number = 7) {
    try {
        const actor = await verifyMailboxActor(scope);
        const userId = actor.userId;
        const gmail = await getGmailClientForUser(userId);
        if (!gmail) return { success: false, error: "Gmail not connected" };

        const profile = await gmail.users.getProfile({ userId: "me" });
        const myEmail = (profile.data.emailAddress || "").toLowerCase();

        const q = `from:me newer_than:${days}d`;
        const messageIds: string[] = [];
        const resp: any = await gmail.users.messages.list({ userId: "me", q, maxResults: 100 });
        const msgs = resp.data.messages || [];
        for (const m of msgs) if (m.id) messageIds.push(m.id);

        const threadIds = new Set<string>();
        for (const mid of messageIds) {
            const meta = await gmail.users.messages.get({ userId: "me", id: mid, format: "metadata", metadataHeaders: ["threadId"] });
            if (meta.data.threadId) threadIds.add(meta.data.threadId);
        }

        const replyDetails = new Map<string, { email: string, snippet: string, date: string, threadId: string }>();
        for (const tid of Array.from(threadIds)) {
            const th: any = await gmail.users.threads.get({ userId: "me", id: tid, format: "metadata", metadataHeaders: ["From", "Date"] });
            const messages = th.data.messages || [];
            for (const m of messages) {
                const headers = (m.payload?.headers || []).reduce((acc: any, h: any) => {
                    acc[h.name.toLowerCase()] = h.value;
                    return acc;
                }, {} as Record<string, string>);
                const from = (headers["from"] || "").toLowerCase();
                const emailMatch = from.match(/<([^>]+)>/) || from.match(/([^\s@]+@[^\s@]+)/);
                const senderEmail = (emailMatch && emailMatch[1]) ? emailMatch[1] : (emailMatch ? emailMatch[0] : "");

                if (senderEmail && senderEmail !== myEmail) {
                    replyDetails.set(senderEmail, {
                        email: senderEmail,
                        snippet: m.snippet || "",
                        date: headers["date"] || new Date().toISOString(),
                        threadId: tid
                    });
                }
            }
        }

        let updatedCount = 0;
        for (const detail of Array.from(replyDetails.values())) {
            const match = await applyMailboxReply(actor, "gmail", detail);
            if (!match) continue;
            updatedCount++;
            if (match.outreach) {
                try {
                    const sentiment = await analyzeReplySentiment(detail.snippet, {
                        originalSubject: match.outreach.subject || undefined,
                        leadName: [match.target.firstName, match.target.lastName].filter(Boolean).join(" "),
                        leadCompany: match.target.company || undefined,
                    }, actor.userId);
                    await applyMailboxSentiment(actor, match, detail, sentiment);
                } catch {
                    systemLogger.warn("[SYNC_EMAILS] Scoped sentiment analysis failed");
                }
            }
        }

        return { success: true, leadsUpdated: updatedCount };
    } catch (error: any) {
        systemLogger.error("[GMAIL_SYNC] Synchronization failed");
        return { success: false, error: "Mailbox synchronization failed" };
    }
}

/**
 * Syncs Microsoft Outlook for a specific user
 */
export async function syncOutlookForUser(scope: MailboxActor, days: number = 7) {
    try {
        const actor = await verifyMailboxActor(scope);
        const userId = actor.userId;
        const client = await getGraphClient(userId);
        if (!client) return { success: false, error: "Outlook not connected" };

        const me = await client.api("/me").select("mail,userPrincipalName").get();
        const myEmail = (me.mail || me.userPrincipalName || "").toLowerCase();

        const date = new Date();
        date.setDate(date.getDate() - days);
        const filterDate = date.toISOString();

        const messages = await client.api("/me/messages")
            .filter(`receivedDateTime ge ${filterDate}`)
            .select("from,subject,bodyPreview,receivedDateTime,conversationId,id")
            .top(50)
            .get();

        const replyDetails = new Map<string, { email: string, snippet: string, date: string, threadId: string, messageId: string }>();

        for (const msg of messages.value || []) {
            const fromEmail = msg.from?.emailAddress?.address?.toLowerCase();
            if (fromEmail && fromEmail !== myEmail) {
                replyDetails.set(fromEmail, {
                    email: fromEmail,
                    snippet: msg.bodyPreview || "",
                    date: msg.receivedDateTime,
                    threadId: msg.conversationId,
                    messageId: msg.id
                });
            }
        }

        let updatedCount = 0;
        for (const detail of Array.from(replyDetails.values())) {
            if (await applyMailboxReply(actor, "outlook", detail)) updatedCount++;
        }

        return { success: true, leadsUpdated: updatedCount };
    } catch (error: any) {
        systemLogger.error("[OUTLOOK_SYNC] Synchronization failed");
        return { success: false, error: "Mailbox synchronization failed" };
    }
}
