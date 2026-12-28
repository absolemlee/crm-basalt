import {resolveMailboxActor} from "@/lib/mailbox-sync";
import {searchPrivateText} from "@/lib/document-policy";
export async function searchDocuments(query:string,options:{documentIds?:string[];teamId?:string;userId?:string;topK?:number;minScore?:number}){
    if(!options.userId||!options.teamId||!options.documentIds?.length)return [];
    const actor=await resolveMailboxActor(options.userId);
    if(!actor||actor.teamId!==options.teamId)return [];
    try{return (await searchPrivateText(actor,query.slice(0,500),options.documentIds,options.topK??5)).filter(x=>x.score>=(options.minScore??0.1));}catch{return [];}
}
