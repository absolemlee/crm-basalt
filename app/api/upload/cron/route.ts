import {NextResponse} from "next/server";
import {requireCronAuth} from "@/lib/api-auth-guard";
export async function POST(req:Request){
    const auth=requireCronAuth(req);if(auth instanceof Response)return auth;
    return NextResponse.json({error:"Tenant-bound attachment ingestion requires review"},{status:409});
}
