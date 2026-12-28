import type { Prisma } from "@prisma/client";
import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { accountDeny, accountHandler } from "@/lib/account-access";
import { currentMfaUser, requireMfaReauthentication } from "@/lib/mfa-management";
import { prismadb } from "@/lib/prisma";
import { configuredNamespace, getDynamicAuthOptions } from "@/lib/auth";
import { hashOAuthValue, validLinkToken, supportedLoginProviders } from "@/lib/oauth-policy";
import { completeOAuthLink, LINK_COOKIE } from "@/lib/oauth-identity";
import { logActivityInternal } from "@/actions/audit";

function requireOrigin(req: NextRequest) {
    const base = process.env.NEXTAUTH_URL;
    if (!base || req.headers.get("origin") !== new URL(base).origin) accountDeny(403, "Invalid request origin");
}
function json(body: unknown, status = 200) {
    return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
function cookie(response: NextResponse, value: string, maxAge: number) {
    const secure = process.env.NEXTAUTH_URL?.startsWith("https://") === true;
    response.cookies.set(LINK_COOKIE, value, { httpOnly: true, secure, sameSite: secure ? "none" : "lax", path: "/", maxAge });
    return response;
}
export async function GET(req: NextRequest) {
    return accountHandler(async () => {
        const user = await currentMfaUser();
        const options = await getDynamicAuthOptions();
        const links = await prismadb.oAuthIdentity.findMany({ where: { userId: user.id }, select: { provider: true, createdAt: true } });
        const token = req.cookies.get(LINK_COOKIE)?.value;
        const intent = validLinkToken(token) ? await prismadb.oAuthLinkIntent.findUnique({ where: { tokenHash: hashOAuthValue(token) } }) : null;
        const pending = intent?.userId === user.id && intent.sessionVersion === user.session_version && intent.expiresAt > new Date() && intent.identityKey ? intent.provider : null;
        return json({ links, available: options.providers.filter(p => p.type === "oauth").map(p => p.id), pending });
    });
}
export async function POST(req: NextRequest) {
    return accountHandler(async () => {
        requireOrigin(req);
        const user = await currentMfaUser();
        const input = await req.json();
        const token = req.cookies.get(LINK_COOKIE)?.value;
        if (input.action === "cancel") {
            if (validLinkToken(token)) await prismadb.oAuthLinkIntent.deleteMany({ where: { userId: user.id, tokenHash: hashOAuthValue(token) } });
            return cookie(json({ ok: true }), "", 0);
        }
        const provider = input.provider;
        if (typeof provider !== "string" || !supportedLoginProviders.includes(provider as any)) accountDeny(400, "Unsupported provider");
        if (input.action === "confirm") {
            const namespace = configuredNamespace(await getDynamicAuthOptions(), provider);
            if (!namespace || !await completeOAuthLink(token, user.id, user.session_version, namespace)) accountDeny(409, "Link expired, already linked, or account changed");
            await logActivityInternal(user.id, "OAUTH_LINK", "Auth", "Linked provider: " + provider, user.team_id);
            return cookie(json({ ok: true, signInAgain: true }), "", 0);
        }
        await requireMfaReauthentication(user, input);
        if (input.action === "unlink") {
            await prismadb.$transaction(async (tx: Prisma.TransactionClient) => {
                const deleted = await tx.oAuthIdentity.deleteMany({ where: { userId: user.id, provider } });
                if (deleted.count !== 1) accountDeny(404, "Not linked");
                await tx.users.update({ where: { id: user.id, session_version: user.session_version, userStatus: "ACTIVE" }, data: { session_version: { increment: 1 } } });
            });
            await logActivityInternal(user.id, "OAUTH_UNLINK", "Auth", "Unlinked provider: " + provider, user.team_id);
            return cookie(json({ ok: true, signInAgain: true }), "", 0);
        }
        if (input.action !== "start") accountDeny(400, "Invalid action");
        const namespace = configuredNamespace(await getDynamicAuthOptions(), provider);
        if (!namespace) accountDeny(400, "Provider not configured");
        if (await prismadb.oAuthIdentity.findFirst({ where: { userId: user.id, provider } })) accountDeny(409, "Provider already linked");
        const proof = randomBytes(32).toString("base64url");
        await prismadb.$transaction(async (tx: Prisma.TransactionClient) => {
            await tx.oAuthLinkIntent.deleteMany({ where: { userId: user.id } });
            await tx.oAuthLinkIntent.create({ data: { tokenHash: hashOAuthValue(proof), userId: user.id,
                sessionVersion: user.session_version, provider, namespace, expiresAt: new Date(Date.now() + 300_000) } });
        });
        return cookie(json({ ok: true, provider }), proof, 300);
    });
}
