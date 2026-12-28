import {NextResponse} from "next/server";
import {readPublicBody,receiveForm} from "@/lib/form-boundary";
import {CampaignError} from "@/lib/campaign-policy";
const headers={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"Content-Type","Cache-Control":"no-store"};
export const dynamic="force-dynamic";
export async function OPTIONS(){return new Response(null,{status:204,headers});}
export async function POST(req:Request){try{const b=await readPublicBody(req);return NextResponse.json(await receiveForm(b.form_slug,b.data),{headers});}catch(e){return NextResponse.json({success:false,error:e instanceof CampaignError?e.message:"Form unavailable"},{status:e instanceof CampaignError?e.status:503,headers});}}
