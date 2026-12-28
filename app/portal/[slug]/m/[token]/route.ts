import {publicMessage} from "@/lib/portal-access";
import {renderPortalMessage,portalMessageHeaders,renderPortalDenied} from "@/lib/portal-message-view";

export const dynamic="force-dynamic";
export const revalidate=0;

type Props={params:Promise<{slug:string;token:string}>};
export async function GET(_req:Request,{params}:Props) {
    const {slug,token}=await params;
    try {
        const access=await publicMessage(slug,token);
        if(!access)return new Response(renderPortalDenied(),{status:404,headers:portalMessageHeaders});
        const {portal:p,recipient:r,message:m}=access;
        // Commit no response until the bearer and its current relations are verified.
        return new Response(renderPortalMessage({
            name:p.portal_name,primary:p.primary_color,welcome:p.welcome_message,
            greeting:r.first_name,subject:m?.subject??null,body:m?.body_text??null,
            sender:p.show_sender_info?m?.sender_name??null:null,
            sentAt:m?.sentAt??null,
        }),{status:200,headers:portalMessageHeaders});
    } catch {
        return new Response(renderPortalDenied(),{status:503,headers:portalMessageHeaders});
    }
}
