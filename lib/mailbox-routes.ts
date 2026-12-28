import { NextRequest, NextResponse } from "next/server";
import { mailboxBrowserActor, mailboxOrigin, issueMailboxConnection, claimMailboxConnection, connectionCookie, requireMailboxEncryption, type MailboxProvider } from "@/lib/mailbox-connection";
import * as gmail from "@/lib/gmail";
import * as microsoft from "@/lib/microsoft";

const noStore = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const denied = (status: number) => NextResponse.json({ error: "Mailbox connection unavailable" }, { status, headers: noStore });

export async function beginMailbox(req: Request, provider: MailboxProvider) {
    if (req.headers.get("sec-fetch-site") === "cross-site") return denied(403);
    try {
        const actor = await mailboxBrowserActor();
        if (!actor) return denied(401);
        requireMailboxEncryption();
        const config = provider === "google" ? await gmail.resolveGoogleConfig() : await microsoft.resolveMicrosoftConfig();
        const intent = await issueMailboxConnection(actor, provider, config);
        const url = provider === "google" ? gmail.getGmailAuthUrl(config, intent.state, intent.challenge)
            : microsoft.getMicrosoftAuthUrl(config, intent.state, intent.challenge);
        const res = provider === "google" ? NextResponse.json({ ok: true, url, redirectUri: config.redirectUri }, { headers: noStore })
            : NextResponse.redirect(url, { status: 302, headers: noStore });
        const cookie = connectionCookie(provider);
        res.cookies.set(cookie.name, intent.verifier, cookie.options);
        return res;
    } catch { return denied(503); }
}

export async function completeMailbox(req: NextRequest, provider: MailboxProvider) {
    try {
        const actor = await mailboxBrowserActor();
        if (!actor) return denied(401);
        const url = new URL(req.url), code = url.searchParams.get("code"), state = url.searchParams.get("state");
        if (!code || code.length > 8192 || url.searchParams.getAll("code").length !== 1 || url.searchParams.getAll("state").length !== 1) return denied(400);
        const config = provider === "google" ? await gmail.resolveGoogleConfig() : await microsoft.resolveMicrosoftConfig();
        const cookie = connectionCookie(provider);
        const claim = await claimMailboxConnection(actor, provider, config, state, req.cookies.get(cookie.name)?.value || null, url.pathname);
        if (!claim) return denied(403);
        let result: NextResponse;
        try {
            if (provider === "google") await gmail.exchangeCodeForTokens(claim, config, code);
            else await microsoft.exchangeCodeForTokens(claim, config, code);
            // Webhook subscription setup is deliberately separate from account linking.
            // It needs its own authenticated, provider-verified configuration and lifecycle.
            result = NextResponse.redirect(mailboxOrigin() + (provider === "google" ? "/profile?tab=integration&google=connected" : "/en/cms/oauth?status=success"), { status: 302, headers: noStore });
        } catch { result = denied(502); }
        result.cookies.set(cookie.name, "", { ...cookie.options, maxAge: 0 });
        return result;
    } catch { return denied(503); }
}
