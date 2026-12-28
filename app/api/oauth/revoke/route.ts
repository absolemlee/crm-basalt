import {revokeGrant,oauthError} from "@/lib/delegated-oauth";
export async function POST(req:Request){try{return await revokeGrant(req);}catch(e){return oauthError(e);}}
