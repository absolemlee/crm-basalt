"use server";
import {mailboxBrowserActor} from "@/lib/mailbox-connection";
export async function generateNanoBananaImage(_prompt:string,_context:string="blog"){
 const a=await mailboxBrowserActor();if(!a?.isAdmin)throw new Error("Unauthorized");
 throw new Error("Image generation requires a verified tenant provider and private media registration");
}
