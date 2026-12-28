# UOC identity provider and MFA setup (Phase 3 candidate)
Status: implementation candidate; live OAuth activation is not yet certified; isolated local OAuth MFA step-up passed thirteen gates. Do not configure production or share provider secrets in chat.

## 1. Choose an authorized test hostname
Use one HTTPS hostname that you control, denoted `https://TEST-HOST` below. This is a placeholder, not a confirmed domain. The application's `NEXTAUTH_URL` must match that hostname exactly; configure `JWT_SECRET` through the deployment's secret store. Never commit .env or provider secrets. Enable the sign-in UI with `NEXT_PUBLIC_ENABLE_OAUTH=true` only when an authorized test environment exists. Keep credentials login available.

## 2. Provider registrations
| Provider | Where to configure | Redirect URI | Candidate environment keys |
|---|---|---|---|
| Google | [Google OAuth console instructions](https://developers.google.com/identity/protocols/oauth2/web-server) | https://TEST-HOST/api/auth/callback/google | GOOGLE_ID, GOOGLE_SECRET |
| Facebook | [Facebook Login](https://developers.facebook.com/docs/facebook-login/overview/) | https://TEST-HOST/api/auth/callback/facebook | FACEBOOK_ID, FACEBOOK_SECRET |
| Apple | [Sign in with Apple for the web](https://developer.apple.com/help/account/capabilities/configure-sign-in-with-apple-for-the-web/) | https://TEST-HOST/api/auth/callback/apple | APPLE_ID, APPLE_SECRET |
| X / Twitter | [OAuth 2.0 authorization code with PKCE](https://docs.x.com/fundamentals/authentication/oauth-2-0/user-access-token) | https://TEST-HOST/api/auth/callback/twitter | TWITTER_ID, TWITTER_SECRET |
| GitHub (existing optional) | [Register an OAuth app](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app) | https://TEST-HOST/api/auth/callback/github | GITHUB_ID, GITHUB_SECRET |

- Google: create a web OAuth client; configure consent and test users while in testing mode. Use login-specific credentials rather than reusing Gmail/calendar integration permissions. Request basic identity.
- Facebook: create a Meta app with Facebook Login; add the exact valid OAuth redirect URI and test roles; complete the applicable app review and live-mode requirements before enabling public access. No social posting or messaging permission is needed for identity.
- Apple: confirm eligibility and the primary App ID with Sign in with Apple enabled, associate a Services ID; register and verify domains and exact HTTPS return URL. Configure the Services ID as client ID and a signed, expiring client-secret JWT generated securely with the Apple signing key (not the raw .p8 file). Store the signing key separately, track secret expiry and rotate before expiration. [Apple configuration prerequisites](https://developer.apple.com/documentation/signinwithapple/configuring-your-environment-for-sign-in-with-apple). Apple relay addresses and profile details are not account ownership proof.
- X: use an OAuth 2.0 confidential web app with PKCE, register the exact URL, request only the identity-compatible scopes. The installed NextAuth v4 Twitter provider uses the `twitter` callback name and OAuth 2.0; X may return no email. Verify current app access tier and supported scopes before activating.
- GitHub: preserve the existing optional integration using a separate login OAuth app. Azure configuration is preserved but disabled for identity until tenant/issuer validation is implemented.
- Database SystemAuthConfig rows may override environment configurations; a disabled row takes precedence. New credentials should be held in the authorized secret store. Do not expose secrets in tickets, logs, screenshots, chat, or repo.

## 3. Meta ecosystem and later channels
Facebook is the general login. [Instagram professional-account API](https://developers.facebook.com/documentation/business-messaging/instagram-messaging/changelog) concerns business/creator accounts, not universal personal Instagram sign-in; its explicit connector/account association remains pending. [WhatsApp authentication templates](https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/message_templates/) deliver phone-number OTPs, not a general OAuth identity provider; phone verification, challenge lifecycle and delivery configuration remain pending. WhatsApp OTP alone is not privileged MFA. Telegram implementation and pilot are deferred until Phase 10 is certified.

## 4. Link or unlink an existing local account (after test environment is authorized)
1. Sign in using the existing verified local password; account must be active and not forced to reset. An old OAuth-only account should establish a local password through approved verified recovery, not automatic email matching.
2. Profile > Security/MFA > External login providers. Enter current password and, if enrolled, a fresh authenticator code or use the existing passkey when prompted. Choose Link.
3. Authenticate with the desired external provider and review the linked provider confirmation. Confirm while signed into the same local account. The intent expires after five minutes; cancel/retry if it expires. The link is unique to the provider/app/subject and does not replace local email or tenant membership.
4. Sign in again after confirmation (prior sessions are revoked). Direct provider login is limited to linked nonprivileged accounts without local MFA. For linked MFA-enrolled accounts (including privileged accounts), the candidate redirects to an additional local TOTP/passkey prompt before issuing a session. Privileged accounts without an enrolled factor must use local credentials to bootstrap. The isolated validation passed; actual provider tests are still required before rollout.
5. Unlink requires current password plus existing MFA proof when enrolled, and revokes prior sessions. Keep local credentials to avoid lockout.

## 5. MFA enrollment and verification
In Profile Security, enter current password. For an authenticator app, scan the server-issued QR and enter a fresh six-digit code. For a passkey, follow the browser's verification prompt on the authorized origin. Adding/removing a factor revokes sessions; sign in again and verify it works. Management requires current password and an existing factor once enrolled. Privileged accounts cannot remove their last configured factor. Recovery-code issuance and enrollment recovery passed isolated validation. Encryption of existing TOTP secrets, live privileged rollout, recovery without password/codes, and live provider verification remain certification work; do not enable production rollout until verified. Do not disclose QR seeds, verification codes, passkey receipts or recovery material.

## 6. Recovery code candidate
- After enrolling an authenticator or passkey, return to Profile > Security. Enter current password and prove an existing factor; select Generate replacement codes. Save the ten one-time codes offline before signing in again. Only the first response displays codes; no email, chat, or repo storage.
- Lost factor: sign in with password (or a linked OAuth provider) and select Recovery code. This consumes the code and revokes existing sessions. For ten minutes you may use your current local password in Profile > Security to initiate one replacement TOTP or passkey enrollment. Complete it promptly; abandoned or expired enrollment may require another unused code.
- A recovery code cannot by itself disable MFA, issue or rotate codes, or link a new provider. Completing replacement clears all remaining old codes; sign in with the new factor and generate a new set. If you lost a passkey, enroll a new TOTP first, then use it to remove old passkeys and register a replacement. Without password and/or unused recovery codes, follow verified support recovery rather than bypassing MFA.
- Use the dedicated Revoke codes control if offline material is exposed; existing factor proof is mandatory. Recovery passed isolated validation; authorized test deployment and real provider verification are still pending.

## 7. Privileged account enrollment candidate
Privileged (tenant owner/administrator, super administrator, platform or legacy administrative flags) accounts require a configured local TOTP/passkey plus verified proof before ordinary access. A local password-only legacy login redirects to a dedicated limited enrollment page. Re-enter the local password, choose authenticator app or passkey, complete verification, then sign in again with the new factor. If a temporary password is required, enter it and set a new password first; sign in again and enroll. No ordinary CRM/admin/API or provider-linking access is granted during bootstrap. Existing privileged users should verify they have a working local password and factor before authorized rollout; old sessions without verified MFA will require reauth. Existing API keys will deny while the issuer lacks enrolled MFA. Inventory and rotate old keys where appropriate, without deleting them automatically. Recovery codes are alternate local MFA, not a way to remove privileged MFA.

## 8. Authenticator seed encryption (candidate)
Set these values in the authorized deployment secret store, not in GitHub source or chat:
- `UOC_TOTP_KEYS`: a JSON object mapping a short key ID to an independently generated random 32-byte AES key in unpadded base64url. Do not use the JWT signing secret as this key.
- `UOC_TOTP_ACTIVE_KEY`: the ID of the active key.
- `UOC_TOTP_ALLOW_LEGACY=true`: temporary, explicit migration flag for verified use of existing plaintext seeds. New enrollment is encrypted regardless. After confirming all existing TOTP records are encrypted and recovery is available, set to false. Dormant accounts and historical backups need a separately authorized migration and retention plan. Rotate by adding a new key ID, updating active ID, verifying rewrap and retaining old keys until all records/recovery paths are migrated. Do not remove an old key early. Key absence, malformed or unauthenticated ciphertext denies TOTP, so verify secret-store backup/access and recovery before rollout.

The candidate also bounds password credential and password-gated passkey attempts at 12 per canonical account per minute; existing MFA attempt windows still apply. This is account-level protection, not a substitute for trusted perimeter rate limiting or password-reset abuse controls.

## 9. Acceptance checklist before live activation
- Isolated CI acceptance (all prior gates plus OAuth identity contract), review evidence artifacts.
- Authorized nonproduction HTTPS environment, exact callback URLs, secret storage, provider test user/consent.
- Real provider round-trip for each enabled provider, including Apple form_post and X no-email, only after owner authorizes external tests.
- Explicit link+confirm, duplicate/cross-account denial, unlink, expired/cancelled/replayed intent, wrong origin, disabled/changed provider configuration, revoked session, suspended/foreign tenant.
- Local credentials and configured MFA, passkey/TOTP replay prevention; confirm OAuth cannot bypass MFA or forced reset.
- Provider-local MFA step-up and recovery regressions, privileged enforcement and live provider verification before broader rollout.

References: [NextAuth OAuth provider options](https://next-auth.js.org/configuration/providers/oauth), [NextAuth Google provider](https://next-auth.js.org/providers/google). Provider requirements and access tiers must be rechecked when registering actual apps.

### Mailbox and calendar connections are separate from social login
Google Gmail/Calendar and Microsoft Graph delegated access have separate consent scopes and connection intents from UOC account authentication. Configure the authorized test application's exact same-origin callback URI (Google defaults to `/api/google/callback`; the Gmail alias is accepted only if explicitly registered/configured; Microsoft uses `/api/microsoft/callback`). Both use PKCE, one-use browser-bound authorization intent, and require an active non-impersonating local account; existing MFA rules still govern sign-in. Configure `ENCRYPTION_MASTER_KEY` with a securely generated 32-byte hex key in the authorized environment's secret manager, never in chat/source. Reconnect via the integration settings when credentials are incomplete; do not reuse refresh credentials across different accounts. Live mailbox connection and provider revocation require separate authorized testing. Do not register push/webhook subscriptions until independent authenticity and lifecycle review. [Google setup](https://developers.google.com/identity/protocols/oauth2/web-server) · [Microsoft setup](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow).
