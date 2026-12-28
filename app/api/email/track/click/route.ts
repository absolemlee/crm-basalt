import { NextResponse } from "next/server";
// Legacy links accept an arbitrary destination and are not bound to an approved delivery.
// Do not redirect or mutate records until destinations are stored and verified.
export async function GET(){return new NextResponse("Link tracking unavailable",{status:410,headers:{"Cache-Control":"no-store"}});}
