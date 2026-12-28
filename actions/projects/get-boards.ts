import {mailboxBrowserActor} from "@/lib/mailbox-connection";
import {listBoards} from "@/lib/project-boundary";
export const getBoards=async(_userId:string)=>{try{const a=await mailboxBrowserActor();return a?await listBoards(a,true):[];}catch{return[];}};
