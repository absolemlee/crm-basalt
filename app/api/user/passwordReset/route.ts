import {body,reply,boundaryError} from "@/lib/brand-boundary";
import {mailboxOrigin} from "@/lib/mailbox-connection";
import {issuePasswordReset} from "@/lib/password-reset";
export async function POST(req:Request){
 try{
  const origin=req.headers.get("origin");if(req.headers.get("sec-fetch-site")==="cross-site"||(origin&&origin!==mailboxOrigin()))return reply({message:"Cross-origin request denied"},403);
  const b=await body(req);await issuePasswordReset(b.email).catch(()=>false);
  return reply({message:"If an eligible account exists, a reset request has been processed.",status:true});
 }catch(e){return boundaryError(e);}
}
