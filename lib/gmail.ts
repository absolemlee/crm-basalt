import { resolveMailboxActor, verifyMailboxActor } from "@/lib/mailbox-sync";
import { google } from "googleapis";
import { prismadb } from "@/lib/prisma";
import { encryptSecret, decryptSecret } from "@/lib/encryption";
import { mailboxRedirect, finishMailboxConnection, requireMailboxEncryption, connectionNamespace, type ClaimedMailbox, type MailboxConfig } from "@/lib/mailbox-connection";

// Scopes: send and modify (read/thread access for replies/bounces)
export const GMAIL_SCOPES = [
  // Gmail scopes: send, modify, and read profile
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.readonly",
  // Calendar scopes for availability, scheduling, listing, and colors/settings
  "https://www.googleapis.com/auth/calendar",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/calendar.settings.readonly",
  // OIDC scopes (optional) for email identity when needed
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/gmail.settings.basic",
];

export function getOAuth2ClientRedirectUri(): string { return mailboxRedirect("google"); }

export async function resolveGoogleConfig() {
  const config = await prismadb.systemAuthConfig.findUnique({ where: { provider: "google" } });
  if (config && !config.enabled) throw new Error("Google mailbox authorization disabled");
  const clientId = config?.enabled && config?.clientId ? config.clientId : process.env.GMAIL_CLIENT_ID;
  const clientSecret = config?.enabled && config?.clientSecret ? config.clientSecret : process.env.GMAIL_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    throw new Error("Missing Google OAuth configuration. Please configure it in SystemAuthConfig or .env");
  }

  return { clientId, clientSecret, redirectUri: getOAuth2ClientRedirectUri() };
}

export async function getOAuth2Client() {
  const { clientId, clientSecret } = await resolveGoogleConfig();

  const redirectUri = getOAuth2ClientRedirectUri();

  // Log for debugging in case of issues (will appear in server logs)
  if (process.env.NODE_ENV === "production") {
    console.log("[GMAIL_OAUTH] Using redirect URI:", redirectUri);
  }

  return new google.auth.OAuth2(clientId, clientSecret, redirectUri);
}

/** Build a consent URL using an already-issued browser-bound intent. */
export function getGmailAuthUrl(config: MailboxConfig, state: string, challenge: string) {
  connectionNamespace("google", config);
  const oauth2 = new google.auth.OAuth2(config.clientId, config.clientSecret, config.redirectUri);
  return oauth2.generateAuthUrl({
    access_type: "offline", scope: GMAIL_SCOPES, prompt: "consent", include_granted_scopes: true,
    state, code_challenge: challenge, code_challenge_method: "S256" as any,
  });
}
export async function exchangeCodeForTokens(claim: ClaimedMailbox, config: MailboxConfig, code: string) {
  if (claim.provider !== "google" || connectionNamespace("google", config) !== claim.namespace) throw new Error("Invalid mailbox claim");
  requireMailboxEncryption();
  const oauth2 = new google.auth.OAuth2(config.clientId, config.clientSecret, config.redirectUri);
  const { tokens } = await oauth2.getToken({ code, codeVerifier: claim.verifier, redirect_uri: config.redirectUri });
  await finishMailboxConnection(claim, await resolveGoogleConfig(), {
    accessToken: tokens.access_token || "", refreshToken: tokens.refresh_token || "",
    scope: tokens.scope || undefined, expiryDate: tokens.expiry_date ? new Date(tokens.expiry_date) : undefined,
  });
}

/**
 * Return an authorized gmail client for send/sync operations.
 * Will set credentials from DB and attempt to refresh when expired.
 */
export async function getGmailClientForUser(userId: string) {
  const actor = await resolveMailboxActor(userId);
  if (!actor) return null;
  const oauth2 = await getOAuth2Client();
  const token = await prismadb.gmail_Tokens.findFirst({ where: { user: userId, provider: "google" }, orderBy: { updatedAt: "desc" } });
  if (!token) return null;

  oauth2.setCredentials({
    access_token: decryptSecret(token.access_token) || undefined,
    refresh_token: decryptSecret(token.refresh_token) || undefined,
    scope: token.scope || undefined,
    expiry_date: token.expiry_date ? new Date(token.expiry_date).getTime() : undefined,
  });

  // Attempt a silent refresh (googleapis refreshes automatically when needed). Optionally persist.
  try {
    const newTokens = await oauth2.getAccessToken();
    if (!newTokens?.token) return null;
    if (newTokens.token !== decryptSecret(token.access_token)) {
      await verifyMailboxActor(actor);
      const updated = await prismadb.gmail_Tokens.updateMany({
        where: { id: token.id, user: userId, provider: "google", access_token: token.access_token, refresh_token: token.refresh_token },
        data: { access_token: encryptSecret(newTokens.token), expiry_date: oauth2.credentials.expiry_date ? new Date(oauth2.credentials.expiry_date) : token.expiry_date, updatedAt: new Date() } as any,
      });
      if (updated.count !== 1) return null;
    }
  } catch {
    return null;
  }
  await verifyMailboxActor(actor);

  return google.gmail({ version: "v1", auth: oauth2 });
}

/**
 * Utility: send an HTML email via Gmail API for a user. Falls back to null if not connected.
 */
export async function sendViaGmail(
  userId: string,
  to: string,
  subject: string,
  html: string,
  text?: string
): Promise<string | null> {
  const gmail = await getGmailClientForUser(userId);
  if (!gmail) return null;

  // Build multipart/alternative RFC822 message (base64url)
  const boundary = "mixed_" + Math.random().toString(36).slice(2);
  const bodyText = text || html.replace(/<[^>]*>/g, "");
  const raw = [
    `To: ${to}`,
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary=${boundary}`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=\"UTF-8\"",
    "",
    bodyText,
    `--${boundary}`,
    "Content-Type: text/html; charset=\"UTF-8\"",
    "",
    html,
    `--${boundary}--`,
  ].join("\r\n");

  const encoded = Buffer.from(raw)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

  const res = await gmail.users.messages.send({ userId: "me", requestBody: { raw: encoded } });
  return res.data.id || null;
}

/**
 * Get a Google OAuth2 client seeded with the user's stored credentials.
 */
export async function getGoogleOAuth2ForUser(userId: string) {
  const actor = await resolveMailboxActor(userId);
  if (!actor) return null;
  const oauth2 = await getOAuth2Client();
  const token = await prismadb.gmail_Tokens.findFirst({ where: { user: userId, provider: "google" }, orderBy: { updatedAt: "desc" } });
  if (!token) return null;

  oauth2.setCredentials({
    access_token: decryptSecret(token.access_token) || undefined,
    refresh_token: decryptSecret(token.refresh_token) || undefined,
    scope: token.scope || undefined,
    expiry_date: token.expiry_date ? new Date(token.expiry_date).getTime() : undefined,
  });

  await verifyMailboxActor(actor);
  return oauth2;
}

/**
 * Return an authorized Google Calendar client for a user.
 */
export async function getCalendarClientForUser(userId: string) {
  const oauth2 = await getGoogleOAuth2ForUser(userId);
  if (!oauth2) return null;
  return google.calendar({ version: "v3", auth: oauth2 });
}
