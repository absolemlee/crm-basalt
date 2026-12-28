import {mailboxBrowserActor} from "@/lib/mailbox-connection";
import {projectSections} from "@/lib/project-boundary";
import {prismadb} from "@/lib/prisma";
import {plain} from "@/lib/brand-boundary";
export const getBoardSections=async(id:string)=>{try{const a=await mailboxBrowserActor();return a?(await projectSections(prismadb,a,id)).map(s=>({...s,title:plain(s.title,128)})):[];}catch{return[];}};
