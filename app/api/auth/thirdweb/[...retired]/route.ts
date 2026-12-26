import { NextResponse } from "next/server";
function retired() { return NextResponse.json({error:"Wallet authentication retired"}, {status:410}); }
export const GET = retired;
export const POST = retired;
