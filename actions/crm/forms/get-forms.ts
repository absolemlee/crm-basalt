"use server";
import {mailboxBrowserActor} from "@/lib/mailbox-connection";
import {listForms} from "@/lib/form-boundary";
export async function getActiveForms(){try{const a=await mailboxBrowserActor();return a?(await listForms(a)).filter(f=>f.status==="ACTIVE"&&f.visibility==="PUBLIC").map(f=>({id:f.slug,name:f.name})):[];}catch{return [];}}
