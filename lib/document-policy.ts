import type {Documents,Prisma} from "@prisma/client";
import {prismadb} from "@/lib/prisma";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {mailboxBrowserActor} from "@/lib/mailbox-connection";
import {contactMutationScope,isObjectId} from "@/lib/tenant-policy";
import type {MailboxActor} from "@/lib/mailbox-sync";
import {authorizedAsset,assetBytes} from "@/lib/private-storage";
import {ownerDocScope,projectAccess,validProjectLink} from "@/lib/project-document-policy";

export async function documentView(a:MailboxActor,doc:Documents,taskIds:string[]=[]){
    // Preserve table data shape without leaking raw legacy storage keys, URLs, foreign user rows or relation lists.
    const ids=[doc.created_by_user,doc.createdBy,doc.assigned_user].filter(isObjectId);
    const users:Array<{id:string;name:string|null}>=await prismadb.users.findMany({where:{id:{in:ids},team_id:a.teamId},select:{id:true,name:true}});
    const local=(id:string|null)=>id&&users.some(u=>u.id===id)?id:null;
    const name=(id:string|null)=>{const u=users.find(x=>x.id===id);return u?{name:u.name}:null;};
    let url="";
    if(doc.key)try{const {asset}=await authorizedAsset(a,doc.key);if(asset.documentId===doc.id)url="/api/media/"+asset.objectKey;}catch{}
    return {...doc,document_file_url:url,key:null,hash:null,created_by_user:local(doc.created_by_user),createdBy:local(doc.createdBy),assigned_user:local(doc.assigned_user),
        created_by:name(doc.created_by_user),assigned_to_user:name(doc.assigned_user),tags:null,connected_documents:[],invoiceIDs:[],opportunityIDs:[],contactsIDs:[],tasksIDs:taskIds,crm_accounts_tasksIDs:[],leadsIDs:[],accountsIDs:[],leadPoolsIDs:[]};
}
export async function listDocuments(a:MailboxActor,extra:Prisma.DocumentsWhereInput={}){
    await confirmActor(prismadb,a);
    const rows:Documents[]=await prismadb.documents.findMany({where:{AND:[ownerDocScope(a),extra]},take:100,orderBy:{date_created:"desc"}});
    const result=await Promise.all(rows.map(doc=>documentView(a,doc)));
    await confirmActor(prismadb,a);return result;
}
export async function projectDocuments(a:MailboxActor,projectId:string){
    await confirmActor(prismadb,a);await projectAccess(prismadb,a,projectId);
    const links=await prismadb.uocProjectDocumentLink.findMany({where:{teamId:a.teamId,projectId},take:100,orderBy:{createdAt:"desc"}});
    const result=[];
    for(const l of links){
        const [doc,asset]=await Promise.all([prismadb.documents.findFirst({where:{id:l.documentId,team_id:a.teamId}}),prismadb.uocStoredAsset.findFirst({where:{id:l.assetId,teamId:a.teamId}})]);
        if(doc&&asset&&await validProjectLink(prismadb,a,doc,asset,l))result.push(await documentView(a,doc,[l.taskId]));
    }
    await confirmActor(prismadb,a);await projectAccess(prismadb,a,projectId);return result;
}
export async function relatedDocuments(a:MailboxActor,kind:"account"|"contact"|"opportunity",id:string){
    if(!isObjectId(id))return [];
    if(kind==="account"){
        if(!await prismadb.crm_Accounts.findFirst({where:{id,team_id:a.teamId,...(a.isAdmin?{}:{OR:[{assigned_to:a.userId},{createdBy:a.userId}]})},select:{id:true}}))return [];
        return listDocuments(a,{accountsIDs:{has:id}});
    }
    if(kind==="contact"){
        if(!await prismadb.crm_Contacts.findFirst({where:{id,...contactMutationScope(a)},select:{id:true}}))return [];
        return listDocuments(a,{contactsIDs:{has:id}});
    }
    if(!await prismadb.crm_Opportunities.findFirst({where:{id,team_id:a.teamId,...(a.isAdmin?{}:{OR:[{assigned_to:a.userId},{createdBy:a.userId},{created_by:a.userId}]})},select:{id:true}}))return [];
    return listDocuments(a,{opportunityIDs:{has:id}});
}
export async function currentDocumentList(extra:Prisma.DocumentsWhereInput={}){try{const a=await mailboxBrowserActor();return a?await listDocuments(a,extra):[];}catch{return [];}}
export async function currentRelatedDocuments(kind:"account"|"contact"|"opportunity",id:string){try{const a=await mailboxBrowserActor();return a?await relatedDocuments(a,kind,id):[];}catch{return [];}}
export async function currentProjectDocuments(id:string){try{const a=await mailboxBrowserActor();return a?await projectDocuments(a,id):[];}catch{return [];}}
async function documentAsset(a:MailboxActor,id:string){
    if(!isObjectId(id))return problem(400,"Invalid document");
    const doc=await prismadb.documents.findFirst({where:{id,team_id:a.teamId,status:"ACTIVE"}});
    if(!doc?.key)return problem(404,"Document unavailable");
    const access=await authorizedAsset(a,doc.key);
    if(access.asset.documentId!==doc.id||access.asset.purpose!=="DOCUMENT")return problem(404,"Document unavailable");
    return {doc,...access};
}
// Index only bounded UTF-8 private text. No external embeddings, PDF parser or arbitrary URL fetch.
type Reader=Parameters<typeof assetBytes>[2];
export async function indexPrivateText(a:MailboxActor,id:string,read?:Reader){
    const {doc,asset}=await documentAsset(a,id);
    if(!a.isAdmin&&asset.ownerId!==a.userId)return problem(403,"Only owner or manager can index the document");
    if(asset.mime!=="text/plain"||asset.bytes>65536)return problem(409,"Only private UTF-8 text up to 64 KiB can be indexed");
    const {buffer}=await assetBytes(a,asset.objectKey,read);
    let text:string;try{text=new TextDecoder("utf-8",{fatal:true}).decode(buffer);}catch{return problem(400,"Invalid UTF-8 text");}
    if(text.includes("\u0000"))return problem(400,"Invalid text");
    await documentAsset(a,id);
    await prismadb.$transaction(async (db:DB)=>{
        await confirmActor(db,a);
        const current=await db.uocStoredAsset.findFirst({where:{id:asset.id,teamId:a.teamId,documentId:id,digest:asset.digest,state:"READY"}});
        if(!current||!await db.documents.findFirst({where:{id,team_id:a.teamId,status:"ACTIVE",created_by_user:asset.ownerId,key:asset.objectKey},select:{id:true}}))return problem(409,"Document changed");
        await db.uocDocumentTextIndex.upsert({where:{documentId:id},create:{documentId:id,teamId:a.teamId,assetId:asset.id,digest:asset.digest,text,indexedBy:a.userId},
            update:{teamId:a.teamId,assetId:asset.id,digest:asset.digest,text,indexedBy:a.userId}});
        await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:doc.id,action:"DOCUMENT_TEXT_INDEXED"}});
    });
    return{documentId:id,status:"indexed",textLength:text.length};
}
export async function searchPrivateText(a:MailboxActor,q:string,ids?:string[],top=5){
    await confirmActor(prismadb,a);
    if(typeof q!=="string"||!q.trim()||q.length>500||!Number.isInteger(top)||top<1||top>20)return problem(400,"Invalid search");
    if(ids!==undefined&&(!Array.isArray(ids)||!ids.length||ids.length>50||!ids.every(isObjectId)))return problem(400,"Invalid document selection");
    if(ids)for(const id of ids)await documentAsset(a,id);
    const terms=Array.from(new Set(q.toLowerCase().trim().split(/\s+/).filter(Boolean))).slice(0,10);
    const rows=await prismadb.uocDocumentTextIndex.findMany({where:{teamId:a.teamId,...(ids?{documentId:{in:ids}}:{}),OR:terms.map(term=>({text:{contains:term,mode:"insensitive" as const}}))},take:100});
    const result=[];
    for(const row of rows){
        try{
            const {doc,asset}=await documentAsset(a,row.documentId);
            if(row.assetId!==asset.id||row.digest!==asset.digest)continue;
            const lower=row.text.toLowerCase(),matched=terms.filter(t=>lower.includes(t));
            if(!matched.length)continue;
            const at=lower.indexOf(matched[0]);
            result.push({documentId:doc.id,documentName:doc.document_name,content:row.text.slice(Math.max(0,at-100),at+400),score:matched.length/terms.length,chunkIndex:0});
        }catch{}
    }
    await confirmActor(prismadb,a);return result.sort((x,y)=>y.score-x.score).slice(0,top);
}
