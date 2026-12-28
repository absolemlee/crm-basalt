import { mailboxBrowserActor } from "@/lib/mailbox-connection";
import { knownContact,knownAccount } from "@/lib/lead-conversion";

/** Legacy browser wrappers. No caller-supplied tenant/user authority; internal services use their validated actor. */
export async function ensureContactForLead(leadId:string):Promise<string|null>{
    const actor=await mailboxBrowserActor();if(!actor)return null;
    return knownContact(actor,leadId);
}
export async function ensureAccountForLead(leadId:string):Promise<string|null>{
    const actor=await mailboxBrowserActor();if(!actor)return null;
    return knownAccount(actor,leadId);
}
