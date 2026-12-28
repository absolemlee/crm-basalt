import NextAuth from "next-auth";
import { getDynamicAuthOptions, requestOAuthOptions } from "@/lib/auth";
import { LINK_COOKIE } from "@/lib/oauth-identity";
import { STEP_COOKIE, STEP_TTL } from "@/lib/oauth-step";
import { NextRequest } from "next/server";

const handler = async (req: NextRequest, context: any) => {
    const authOptions = await getDynamicAuthOptions();
    let pending: string | undefined;
    const response = await NextAuth(req as any, context, requestOAuthOptions(authOptions,
        req.cookies.get(LINK_COOKIE)?.value, req.nextUrl.pathname.endsWith("/apple"),
        req.cookies.get(STEP_COOKIE)?.value, value => { pending = value; }));
    if (pending !== undefined) {
        const secure = process.env.NEXTAUTH_URL?.startsWith("https://") === true;
        response.headers.append("Set-Cookie", STEP_COOKIE + "=" + pending + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + (pending ? STEP_TTL : 0) + (secure ? "; Secure" : ""));
    }
    return response;
};

export { handler as GET, handler as POST };
