import { NextResponse } from "next/server";
import { accountHandler, requireAccount, accountDeny, updateAccount } from "@/lib/account-access";
export async function PUT(req: Request, props: { params: Promise<{ userId: string }> }) {
    return accountHandler(async () => {
        const { target } = await requireAccount((await props.params).userId, "self");
        const { language } = await req.json();
        if (language !== "en") accountDeny(400, "Unsupported language");
        await updateAccount(target, { userLanguage: "en" });
        return NextResponse.json({ language });
    });
}
