import {delegatedLeads,oauthError} from "@/lib/delegated-oauth";
export async function GET(req:Request){try{return await delegatedLeads(req);}catch(e){return oauthError(e);}}
