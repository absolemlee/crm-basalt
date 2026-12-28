import {Metadata} from "next";
import {notFound} from "next/navigation";
import {publicMessage} from "@/lib/portal-access";
import MessageViewer from "./MessageViewer";
export const dynamic="force-dynamic";
export const revalidate=0;
export const metadata:Metadata={title:"Message Portal",robots:"noindex, nofollow",referrer:"no-referrer"};
type Props={params:Promise<{slug:string;token:string}>};
export default async function MessagePortalPage({params}:Props){
    const {slug,token}=await params;
    const access=await publicMessage(slug,token);
    if(!access)notFound();
    const {portal:p,recipient:r,message:m}=access;
    if(!m)return <main className="p-10">No messages available.</main>;
    // Never serialize access credentials, private nested fields, or third-party remote images with the bearer view.
    const portal={id:p.id,portal_name:p.portal_name,portal_slug:p.portal_slug,logo_url:null,primary_color:p.primary_color,secondary_color:p.secondary_color,welcome_message:p.welcome_message,show_sender_info:p.show_sender_info};
    const message={id:m.id,subject:m.subject,body_text:m.body_text,body_html:null,mobile_html:null,sender_name:p.show_sender_info?m.sender_name:null,sender_email:null,sender_avatar:null,sentAt:m.sentAt};
    const recipient={id:r.id,email:"",phone:null,first_name:r.first_name,last_name:r.last_name,company:null};
    return <MessageViewer portal={portal} message={message} recipient={recipient} deviceType="mobile"/>;
}
