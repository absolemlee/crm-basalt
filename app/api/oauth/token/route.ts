import {exchangeGrant,oauthError} from "@/lib/delegated-oauth";
export async function POST(req:Request){try{return await exchangeGrant(req);}catch(e){return oauthError(e);}}
