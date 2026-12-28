import {body,reply,boundaryError} from "@/lib/brand-boundary";
import {mailboxOrigin} from "@/lib/mailbox-connection";
import {consumePasswordReset} from "@/lib/password-reset";
export async function POST(req:Request){try{
 const origin=req.headers.get("origin");if(req.headers.get("sec-fetch-site")==="cross-site"||(origin&&origin!==mailboxOrigin()))return reply({message:"Cross-origin request denied"},403);
 const b=await body(req);
 return await consumePasswordReset(b.token,b.newPassword)?reply({message:"Password successfully reset"}):reply({message:"Invalid or expired token, or invalid password"},400);
}catch(e){return boundaryError(e);}}
