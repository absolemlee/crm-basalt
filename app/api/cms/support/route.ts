import {supportInbox} from "@/lib/platform-support";
import {publicReply,publicError} from "@/lib/public-intake-boundary";
export async function GET(req:Request){try{return publicReply(await supportInbox(Number(new URL(req.url).searchParams.get("limit")??20)));}catch(e){return publicError(e);}}
