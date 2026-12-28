import { createHash } from "node:crypto";

export const supportedLoginProviders = ["google", "github", "facebook", "apple", "twitter"] as const;
export const hashOAuthValue = (value: string) => createHash("sha256").update(value).digest("hex");
export function providerNamespace(provider: unknown, clientId: unknown): string | null {
    if (!supportedLoginProviders.includes(provider as any) || typeof clientId !== "string" || !clientId.trim() || clientId.length > 512) return null;
    return hashOAuthValue(JSON.stringify([provider, clientId]));
}
/** Only called with the provider account returned by a verified NextAuth callback. */
export function externalIdentityKey(account: any, namespace: string | null): string | null {
    if (!namespace || account?.type !== "oauth" || !supportedLoginProviders.includes(account.provider) ||
        typeof account.providerAccountId !== "string" || !account.providerAccountId.trim() || account.providerAccountId.length > 1024) return null;
    return hashOAuthValue(JSON.stringify([namespace, account.provider, account.providerAccountId]));
}
export const validLinkToken = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
