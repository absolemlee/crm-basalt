import {createHash} from "node:crypto";
import type {Documents,UocStoredAsset,UocProjectDocumentLink,Prisma} from "@prisma/client";
import {prismadb} from "@/lib/prisma";
import {confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {isObjectId} from "@/lib/tenant-policy";
import type {MailboxActor} from "@/lib/mailbox-sync";
const stable=(...s:string[])=>createHash("sha256").update(JSON.stringify(s)).digest("hex").slice(0,24);
export const ownerDocScope=(a:MailboxActor):Prisma.DocumentsWhereInput=>({team_id:a.teamId,...(a.isAdmin?{}:{OR:[{created_by_user:a.userId},{created_by_user:null,createdBy:a.userId}]})});
export async function projectAccess(db:DB,a:MailboxActor,id:unknown,write=false){
    if(!isObjectId(id))return problem(400,"Invalid project");
    const board=await db.boards.findFirst({where:{id,team_id:a.teamId,...(write?{status:{not:"ARCHIVED"}}:{}),...(a.isAdmin?{}:{OR:[{user:a.userId},{createdBy:a.userId},...(!write?[{sharedWith:{has:a.userId}}]:[]),{project_members:{some:{user:a.userId,role:{in:write?["MEMBER","LEAD"]:["MEMBER","LEAD","VIEWER"]}}}}]})},select:{id:true}});
    if(!board)return problem(404,"Project unavailable");
    return board;
}
export async function validProjectLink(db:DB,a:MailboxActor,doc:Documents,asset:UocStoredAsset,l:UocProjectDocumentLink){
    if(l.teamId!==a.teamId||doc.team_id!==a.teamId||doc.status!=="ACTIVE"||asset.teamId!==a.teamId||asset.state!=="READY"||asset.purpose!=="DOCUMENT"||asset.documentId!==doc.id||asset.ownerId!==doc.created_by_user||asset.objectKey!==doc.key||l.documentId!==doc.id||l.assetId!==asset.id||!doc.tasksIDs.includes(l.taskId))return false;
    try{await projectAccess(db,a,l.projectId);}catch{return false;}
    const [section,task]=await Promise.all([db.sections.findFirst({where:{id:l.sectionId,board:l.projectId},select:{id:true}}),
        db.tasks.findFirst({where:{id:l.taskId,team_id:a.teamId,section:l.sectionId,documentIDs:{has:doc.id}},select:{id:true}})]);
    return !!section&&!!task;
}
export async function canReadLinkedFile(db:DB,a:MailboxActor,doc:Documents,asset:UocStoredAsset){
    const links=await db.uocProjectDocumentLink.findMany({where:{teamId:a.teamId,documentId:doc.id,assetId:asset.id},take:100});
    for(const l of links)if(await validProjectLink(db,a,doc,asset,l))return true;
    return false;
}
// Caller holds a transaction. Registry ownership and manifest are validated again, never client associations.
export async function linkDocumentTx(db:DB,a:MailboxActor,projectId:string,documentId:string){
    await confirmActor(db,a);await projectAccess(db,a,projectId,true);
    const board=await db.boards.findFirst({where:{id:projectId,team_id:a.teamId,status:{not:"ARCHIVED"}},select:{id:true,status:true,updatedAt:true}});
    if(!board)return problem(404,"Project unavailable");
    const touched=await db.boards.updateMany({where:{id:board.id,team_id:a.teamId,status:board.status,updatedAt:board.updatedAt},data:{updatedBy:a.userId,updatedAt:new Date()}});
    if(touched.count!==1)return problem(409,"Project changed");
    if(!isObjectId(documentId))return problem(400,"Invalid document");
    const doc=await db.documents.findFirst({where:{id:documentId,status:"ACTIVE",...ownerDocScope(a)}});
    if(!doc)return problem(404,"Document unavailable");
    if(!doc.created_by_user||!doc.key)return problem(409,"Verified private document required");
    const assets=await db.uocStoredAsset.findMany({where:{teamId:a.teamId,documentId,state:"READY",purpose:"DOCUMENT",ownerId:doc.created_by_user,objectKey:doc.key},take:2});
    if(assets.length!==1||(!a.isAdmin&&assets[0].ownerId!==a.userId))return problem(409,"Verified private document required");
    const asset=assets[0],old=await db.uocProjectDocumentLink.findUnique({where:{projectId_documentId:{projectId,documentId}}});
    if(old){if(!await validProjectLink(db,a,doc,asset,old))return problem(409,"Project link requires review");return{doc,link:old};}
    // Avoid granting uncontrolled broad access to legacy task relationships.
    const previous=await db.uocProjectDocumentLink.findMany({where:{documentId,teamId:a.teamId},take:100});
    if(doc.tasksIDs.some(id=>!previous.some(l=>l.taskId===id))||previous.length>=100)return problem(409,"Existing document relationships require review");
    const sectionId=stable("uoc-project-documents",a.teamId,projectId),taskId=stable("uoc-project-document",a.teamId,projectId,documentId);
    const section=await db.sections.findUnique({where:{id:sectionId}});
    if(section&&section.board!==projectId)return problem(409,"Project section requires review");
    if(!section)await db.sections.create({data:{id:sectionId,board:projectId,title:"Documents",position:0,v:0}});
    if(await db.tasks.findUnique({where:{id:taskId},select:{id:true}}))return problem(409,"Project task requires review");
    await db.tasks.create({data:{id:taskId,team_id:a.teamId,section:sectionId,title:doc.document_name.slice(0,200),position:0,priority:"Normal",user:a.userId,createdBy:a.userId,v:0,documentIDs:[doc.id]}});
    const updated=await db.documents.updateMany({where:{id:doc.id,team_id:a.teamId,...(doc.tasksIDs.length?{tasksIDs:{equals:doc.tasksIDs}}:{})},data:{tasksIDs:{set:[...doc.tasksIDs,taskId]}}});
    if(updated.count!==1)return problem(409,"Document relationships changed");
    const link=await db.uocProjectDocumentLink.create({data:{teamId:a.teamId,projectId,documentId,assetId:asset.id,sectionId,taskId,createdBy:a.userId}});
    await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:doc.id,action:"DOCUMENT_LINKED_TO_PROJECT"}});
    return{doc:{...doc,tasksIDs:[...doc.tasksIDs,taskId]},link};
}
export async function linkProjectDocument(a:MailboxActor,projectId:string,documentId:string){
    try{return await prismadb.$transaction((db:DB)=>linkDocumentTx(db,a,projectId,documentId));}
    catch(e:any){if(!["P2002","P2034"].includes(e?.code))throw e;return await prismadb.$transaction((db:DB)=>linkDocumentTx(db,a,projectId,documentId));}
}
