import NextAuth from "next-auth";
import { getDynamicAuthOptions, requestOAuthOptions } from "@/lib/auth";
import { LINK_COOKIE } from "@/lib/oauth-identity";
import { NextRequest } from "next/server";

const handler = async (req: NextRequest, context: any) => {
    const authOptions = await getDynamicAuthOptions();
    return NextAuth(req as any, context, requestOAuthOptions(authOptions, req.cookies.get(LINK_COOKIE)?.value, req.nextUrl.pathname.endsWith("/apple")));
};

export { handler as GET, handler as POST };
