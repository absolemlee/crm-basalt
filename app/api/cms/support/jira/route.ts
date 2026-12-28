import {supportOperator} from "@/lib/platform-support";
import {mailboxOrigin} from "@/lib/mailbox-connection";
import {problem} from "@/lib/campaign-policy";
import {publicReply,publicError} from "@/lib/public-intake-boundary";
export async function POST(req:Request){try{
 await supportOperator();if(req.headers.get("origin")!==mailboxOrigin()||req.headers.get("sec-fetch-site")==="cross-site")return problem(403,"Origin denied");
 return publicReply({error:"Verified Jira connector is not configured"},409);
}catch(e){return publicError(e);}}
