import {prismadb} from "@/lib/prisma";
import {notFound} from "next/navigation";
import {Metadata} from "next";
export const metadata:Metadata={title:"Message Portal",robots:"noindex,nofollow",referrer:"no-referrer"};
export const dynamic="force-dynamic";
export default async function PortalPage({params}:{params:Promise<{slug:string}>}){
    const {slug}=await params;
    const p=await prismadb.crm_Message_Portal.findFirst({where:{portal_slug:slug,assigned_team:{is:{status:"ACTIVE"}}},select:{portal_name:true,welcome_message:true}});
    if(!p)notFound();
    return <main className="min-h-screen flex flex-col items-center justify-center gap-4 p-8 text-center"><h1 className="text-3xl font-bold">{p.portal_name||"Message Portal"}</h1><p>{p.welcome_message}</p><p>Use the secure invitation link issued by your contact. Phone-number lookup is not authentication.</p></main>;
}
