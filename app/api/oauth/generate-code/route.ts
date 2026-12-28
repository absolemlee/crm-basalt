import {inspectGrant,approveGrant,oauthError} from "@/lib/delegated-oauth";
export async function GET(req:Request){try{return await inspectGrant(req);}catch(e){return oauthError(e);}}
export async function POST(req:Request){try{return await approveGrant(req);}catch(e){return oauthError(e);}}
