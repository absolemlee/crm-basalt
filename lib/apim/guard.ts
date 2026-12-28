import { authorizeApiKey } from "@/lib/api-key-auth";

/** APIM and V1 use the same current issuer, tenant, key, quota and audit checks. */
export async function validateApiKey(req: Request) {
  const result = await authorizeApiKey(req);
  if (result.auth) return { ...result.auth, status: 200 };
  return {
    error: result.status === 429 ? "Rate limit exceeded" : result.status === 503 ? "Authorization unavailable" : "Invalid or revoked API Key.",
    status: result.status,
  };
}
