import {browserCampaignActor} from "@/lib/campaign-policy";
import {oauthError,oauthReply} from "@/lib/delegated-oauth";
export async function POST(req:Request){try{await browserCampaignActor(req);return oauthReply({message:"Verified tenant-bound BasaltECHO transport is not configured"},409);}catch(e){return oauthError(e);}}
