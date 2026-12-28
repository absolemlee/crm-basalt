import { resolveMailboxActor, verifyMailboxActor } from "@/lib/mailbox-sync";
import { Client } from "@microsoft/microsoft-graph-client";
import "isomorphic-fetch";
import { prismadb } from "@/lib/prisma";
import { encryptSecret, decryptSecret } from "@/lib/encryption";
import { mailboxRedirect, finishMailboxConnection, requireMailboxEncryption, connectionNamespace, type ClaimedMailbox, type MailboxConfig } from "@/lib/mailbox-connection";

// Scopes for Calendar and Offline Access
const SCOPES = [
    "User.Read",
    "Calendars.ReadWrite",
    "Mail.Read",
    "offline_access" // Crucial for refresh tokens
].join(" ");

export async function resolveMicrosoftConfig() {
    const config = await prismadb.systemAuthConfig.findUnique({ where: { provider: "microsoft" } });
    if (config && !config.enabled) throw new Error("Microsoft mailbox authorization disabled");
    const clientId = config?.enabled && config?.clientId ? config.clientId : process.env.AZURE_CLIENT_ID;
    const clientSecret = config?.enabled && config?.clientSecret ? config.clientSecret : process.env.AZURE_CLIENT_SECRET;
    const tenantId = config?.enabled && config?.tenantId ? config.tenantId : (process.env.AZURE_TENANT_ID || "common");

    if (!clientId || !clientSecret) throw new Error("Microsoft mailbox OAuth configuration unavailable");
    const result = { clientId, clientSecret, tenantId, redirectUri: mailboxRedirect("microsoft") };
    connectionNamespace("microsoft", result);
    return result;
}

export function getMicrosoftAuthUrl(config: MailboxConfig, state: string, challenge: string) {
    connectionNamespace("microsoft", config);
    const params = new URLSearchParams({ client_id: config.clientId, response_type: "code", redirect_uri: config.redirectUri,
        response_mode: "query", scope: SCOPES, state, code_challenge: challenge, code_challenge_method: "S256" });
    return `https://login.microsoftonline.com/${config.tenantId}/oauth2/v2.0/authorize?${params.toString()}`;
}

export async function exchangeCodeForTokens(claim: ClaimedMailbox, config: MailboxConfig, code: string) {
    if (claim.provider !== "microsoft" || connectionNamespace("microsoft", config) !== claim.namespace) throw new Error("Invalid mailbox claim");
    requireMailboxEncryption();
    const params = new URLSearchParams({ client_id: config.clientId, scope: SCOPES, code, redirect_uri: config.redirectUri,
        grant_type: "authorization_code", client_secret: config.clientSecret, code_verifier: claim.verifier });
    const response = await fetch(`https://login.microsoftonline.com/${config.tenantId}/oauth2/v2.0/token`, {
        method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: params.toString(), redirect: "error",
    });
    if (!response.ok) throw new Error("Mailbox token exchange failed");
    const data = await response.json();
    await finishMailboxConnection(claim, await resolveMicrosoftConfig(), {
        accessToken: typeof data.access_token === "string" ? data.access_token : "",
        refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : "",
        scope: typeof data.scope === "string" ? data.scope : undefined,
        expiryDate: Number.isFinite(data.expires_in) && data.expires_in > 0 ? new Date(Date.now() + data.expires_in * 1000) : undefined,
    });
}

/**
 * Get an authenticated Microsoft Graph Client for a user
 */
export async function getGraphClient(userId: string) {
    const actor = await resolveMailboxActor(userId);
    if (!actor) return null;
    const token = await prismadb.microsoft_Tokens.findFirst({
        where: { user: userId, provider: "microsoft" }, orderBy: { updatedAt: "desc" },
    });

    if (!token) return null;

    const { clientId, clientSecret, tenantId, redirectUri } = await resolveMicrosoftConfig();

    // Check expiry
    let accessToken = decryptSecret(token.access_token) || token.access_token;
    if (!accessToken) return null;
    if (token.expiry_date && new Date() > token.expiry_date) {
        if (!token.refresh_token) return null;
        // Refresh
        try {
            const params = new URLSearchParams({
                client_id: clientId!,
                scope: SCOPES,
                refresh_token: decryptSecret(token.refresh_token) || token.refresh_token,
                redirect_uri: redirectUri,
                grant_type: "refresh_token",
                client_secret: clientSecret!,
            });

            const response = await fetch(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
                method: "POST",
                headers: { "Content-Type": "application/x-www-form-urlencoded" },
                body: params.toString(), redirect: "error",
            });

            const data = await response.json();
            if (response.ok && typeof data.access_token === "string" && data.access_token) {
                await verifyMailboxActor(actor);
                accessToken = data.access_token;
                // Update DB
                const updated = await prismadb.microsoft_Tokens.updateMany({
                    where: { id: token.id, user: userId, provider: "microsoft", access_token: token.access_token, refresh_token: token.refresh_token },
                    data: {
                        access_token: encryptSecret(data.access_token) || "",
                        refresh_token: encryptSecret(data.refresh_token || (decryptSecret(token.refresh_token) || token.refresh_token)) || "",
                        expiry_date: new Date(Date.now() + data.expires_in * 1000),
                        updatedAt: new Date(),
                    },
                });
                if (updated.count !== 1) return null;
            } else return null;
        } catch (e) {
            console.error("Failed to refresh Microsoft token");
            return null;
        }
    }

    await verifyMailboxActor(actor);
    const client = Client.init({
        authProvider: (done) => {
            done(null, accessToken);
        },
    });

    return client;
}
