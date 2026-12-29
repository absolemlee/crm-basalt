import type {Sections} from "@prisma/client";
import {mailboxBrowserActor} from "@/lib/mailbox-connection";
import {projectScope} from "@/lib/project-boundary";
import {prismadb} from "@/lib/prisma";
import {plain} from "@/lib/brand-boundary";
export const getSections=async()=>{try{const a=await mailboxBrowserActor();if(!a)return[];const b=await prismadb.boards.findMany({where:projectScope(a),take:200,select:{id:true}});const s=await prismadb.sections.findMany({where:{board:{in:b.map((x:{id:string})=>x.id)}},take:1000});return s.map((x:Sections)=>({...x,title:plain(x.title,128)}));}catch{return[];}};
