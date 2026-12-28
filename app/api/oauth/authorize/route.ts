import {beginGrant,oauthError} from "@/lib/delegated-oauth";
export async function GET(req:Request){try{return await beginGrant(req);}catch(e){return oauthError(e);}}
