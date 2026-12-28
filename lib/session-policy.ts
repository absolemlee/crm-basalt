import { isObjectId, isPlatformPrincipal } from "@/lib/tenant-policy";

export const SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;
export function canonicalEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

export function validSessionClaims(token: any, now = Math.floor(Date.now() / 1000)): boolean {
  return isObjectId(token?.id) && !!canonicalEmail(token.email) &&
    Number.isSafeInteger(token.session_version) && token.session_version >= 1 &&
    Number.isSafeInteger(token.uocIssuedAt) && token.uocIssuedAt <= now + 30 &&
    now - token.uocIssuedAt < SESSION_MAX_AGE_SECONDS;
}

export function currentSessionMatches(token: any, user: any, now = Math.floor(Date.now() / 1000)): boolean {
  return validSessionClaims(token, now) && user?.id === token.id &&
    canonicalEmail(user.email) === canonicalEmail(token.email) &&
    user.userStatus === "ACTIVE" && user.session_version === token.session_version &&
    (!user.team_id || user.assigned_team?.status === "ACTIVE" || isPlatformPrincipal(user));
}

/** OAuth is not permitted to bypass local MFA or password-reset requirements. */
export function oauthMaySignIn(user: any): boolean {
  return user?.userStatus === "ACTIVE" && !user.mfaEnabled && !user.mustChangePassword;
}
