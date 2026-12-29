import {browserCampaignActor} from "@/lib/campaign-policy";
import {oauthError,oauthReply} from "@/lib/delegated-oauth";
async function unavailable(req:Request){try{await browserCampaignActor(req,req.method!=="GET");return oauthReply({message:"Verified tenant-bound BasaltECHO transport is not configured"},409);}catch(e){return oauthError(e);}}
export const POST=unavailable;
export const GET=unavailable;
