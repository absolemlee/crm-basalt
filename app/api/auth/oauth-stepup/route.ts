import { NextRequest, NextResponse } from "next/server";
import { configuredNamespace, getDynamicAuthOptions } from "@/lib/auth";
import { recoveryCodeCount } from "@/lib/mfa-recovery";
import { readOAuthStep, stepMethods, STEP_COOKIE, oauthPasskeyOptions, oauthPasskeyVerify, cancelOAuthStep } from "@/lib/oauth-step";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const denied = () => json({ error: "OAuth verification unavailable or expired" }, 400);
export async function GET(req: NextRequest) {
    try {
        const opts = await getDynamicAuthOptions();
        const step = await readOAuthStep(req.cookies.get(STEP_COOKIE)?.value, p => configuredNamespace(opts, p));
        return step ? json({ methods: [...stepMethods(step.user), ...(await recoveryCodeCount(step.user.id) > 0 ? ["RECOVERY"] : [])] }) : denied();
    } catch { return denied(); }
}
export async function POST(req: NextRequest) {
    try {
        if (req.headers.get("origin") !== new URL(process.env.NEXTAUTH_URL || "http://invalid.invalid").origin) return json({ error: "Invalid origin" }, 403);
        const input = await req.json();
        const token = req.cookies.get(STEP_COOKIE)?.value;
        if (input.action === "cancel") {
            await cancelOAuthStep(token);
            const res = json({ ok: true });
            res.cookies.set(STEP_COOKIE, "", { httpOnly: true, secure: process.env.NEXTAUTH_URL?.startsWith("https://"), sameSite: "lax", path: "/", maxAge: 0 });
            return res;
        }
        const opts = await getDynamicAuthOptions();
        const lookup = (p: string) => configuredNamespace(opts, p);
        if (input.action === "options") {
            const options = await oauthPasskeyOptions(token, lookup);
            return options ? json(options) : denied();
        }
        if (input.action === "verify") {
            const receipt = await oauthPasskeyVerify(token, lookup, input.challenge, input.body);
            return receipt ? json({ receipt }) : denied();
        }
        return denied();
    } catch { return denied(); }
}
