import {mailboxBrowserActor} from "@/lib/mailbox-connection";
import {projectScope} from "@/lib/project-boundary";
import {ownerDocScope} from "@/lib/project-document-policy";
import {prismadb} from "@/lib/prisma";
export const getProjectStats=async()=>{try{const a=await mailboxBrowserActor();if(!a)return{activeTasks:0,documents:0};const b=await prismadb.boards.findMany({where:projectScope(a),take:200,select:{id:true}}),s=await prismadb.sections.findMany({where:{board:{in:b.map((x:{id:string})=>x.id)}},take:1000,select:{id:true}});const [activeTasks,documents]=await Promise.all([prismadb.tasks.count({where:{team_id:a.teamId,section:{in:s.map((x:{id:string})=>x.id)},taskStatus:{not:"COMPLETE"}}}),prismadb.documents.count({where:ownerDocScope(a)})]);return{activeTasks,documents};}catch{return{activeTasks:0,documents:0};}};
