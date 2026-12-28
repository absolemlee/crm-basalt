import { Prisma,InternalMessagePriority } from "@prisma/client";
import { canonicalEmail } from "@/lib/session-policy";
import { isObjectId } from "@/lib/tenant-policy";
import { confirmActor,problem,safeString,type DB } from "@/lib/campaign-policy";
import type { MailboxActor } from "@/lib/mailbox-sync";
import { sanitizeHtml } from "@/lib/sanitize-html";

export const messageScope=(actor:MailboxActor):Prisma.InternalMessageWhereInput=>({
    team_id:actor.teamId,OR:[{sender_id:actor.userId,NOT:{labels:{has:"purged"}}},
        {status:{not:"DRAFT"},recipients:{some:{recipient_id:actor.userId,OR:[{is_hidden:false},{is_hidden:null},{is_hidden:{isSet:false}}]}}}]
});
export async function messageRecipients(db:DB,a:MailboxActor,value:unknown,extraEmail?:unknown){
    if(value===undefined)value=[];
    if(!Array.isArray(value)||value.length>50)return problem(400,"Invalid message recipients");
    const entries=[...value,...(extraEmail?[extraEmail]:[])];
    const ids:string[]=[];const emails:string[]=[];
    for(const v of entries){
        if(isObjectId(v))ids.push(v);
        else {const e=canonicalEmail(v);if(!e)return problem(400,"Invalid message recipient");emails.push(e);}
    }
    const users=await db.users.findMany({where:{team_id:a.teamId,userStatus:"ACTIVE",OR:[{id:{in:ids}},{email:{in:emails}}]},select:{id:true,email:true}});
    if(ids.some(id=>!users.some(u=>u.id===id))||emails.some(e=>!users.some(u=>canonicalEmail(u.email)===e)))return problem(403,"Recipient unavailable");
    return Array.from(new Set(users.map(u=>u.id)));
}
export async function getMessage(db:DB,a:MailboxActor,id:unknown){
    await confirmActor(db,a);
    if(!isObjectId(id))return problem(400,"Invalid message ID");
    const message=await db.internalMessage.findFirst({where:{id,...messageScope(a)},include:{recipients:true}});
    if(!message||!await db.users.findFirst({where:{id:message.sender_id,team_id:a.teamId},select:{id:true}}))return problem(404,"Message not found");
    return message;
}
export async function validateParent(db:DB,a:MailboxActor,id:unknown,recipients:string[]){
    if(id==null||id==="")return null;
    const parent=await getMessage(db,a,id);
    if(parent.status==="DRAFT")return problem(409,"Cannot reply to a draft");
    // A thread cannot be silently widened to a different audience.
    const participants=new Set([parent.sender_id,...parent.recipients.map(r=>r.recipient_id)]);
    if(recipients.some(r=>!participants.has(r)))return problem(403,"Thread recipients unavailable");
    return parent.id;
}
export function messageContent(b:any,draft:boolean){
    const subject=safeString(b.subject,500)??"",body_text=safeString(b.body_text,50000)??"",raw=safeString(b.body_html,50000);
    const body_html=raw?sanitizeHtml(raw):undefined;
    if(!draft&&!body_text.trim()&&!body_html)return problem(400,"Message content required");
    if(b.priority!==undefined&&!Object.values(InternalMessagePriority).includes(b.priority))return problem(400,"Invalid priority");
    const labels=b.labels??[];
    if(!Array.isArray(labels)||labels.length>20||labels.some((v:unknown)=>typeof v!=="string"||v.length>100||["trash","archived","purged"].includes(v)))return problem(400,"Invalid labels");
    return {subject,body_text,body_html,priority:(b.priority||"NORMAL") as InternalMessagePriority,labels:Array.from(new Set<string>(labels))};
}
export async function safeMessageView(db:DB,a:MailboxActor,m:Prisma.InternalMessageGetPayload<{include:{recipients:true}}>){
    const users=await db.users.findMany({where:{team_id:a.teamId,id:{in:[m.sender_id,...m.recipients.map(r=>r.recipient_id)]}},select:{id:true}});
    const local=new Set(users.map(u=>u.id));
    if(!local.has(m.sender_id))return null;
    const mine=m.sender_id===a.userId;
    const recipients=m.recipients.filter(r=>local.has(r.recipient_id)&&(mine||r.recipient_id===a.userId||r.recipient_type!=="BCC"));
    const parent=m.parent_id?await db.internalMessage.findFirst({where:{id:m.parent_id,...messageScope(a),status:{not:"DRAFT"}},select:{id:true}}):null;
    return {...m,parent_id:parent?.id??null,thread_id:null,recipients:recipients.map(r=>mine||r.recipient_id===a.userId?r:{recipient_id:r.recipient_id,recipient_type:r.recipient_type}),
        body_html:m.body_html?sanitizeHtml(m.body_html):null,
        labels:mine?m.labels:m.labels.filter(l=>!["trash","archived","purged"].includes(l)),attachment_ids:[]};
}
