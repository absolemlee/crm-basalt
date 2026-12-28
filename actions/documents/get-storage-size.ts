import {prismadb} from "@/lib/prisma";
import {mailboxBrowserActor} from "@/lib/mailbox-connection";
import {ownerDocScope} from "@/lib/project-document-policy";
export async function getStorageSize(){
    try{const a=await mailboxBrowserActor();if(!a)return 0;
        const agg=await prismadb.documents.aggregate({where:ownerDocScope(a),_sum:{size:true}});
        return Math.round(Number(agg._sum.size??0)/10000)/100;
    }catch{return 0;}
}
