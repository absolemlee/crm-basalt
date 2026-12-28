/** External research is not a safe implicit consequence of a CRM email address.
 * Domain extraction is local only; never treat it as a verified organization.
 * Restore research through a separately authorized, egress-constrained connector.
 */
export function extractDomainFromEmail(email:string):string|null{
    if(typeof email!=="string"||email.length>254||!/^[^\s@]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(email))return null;
    const domain=email.split("@")[1].toLowerCase();
    if(!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,63}$/.test(domain)||domain.split(".").some(v=>v.length>63||v.startsWith("-")||v.endsWith("-")))return null;
    return ["gmail.com","yahoo.com","hotmail.com","outlook.com","aol.com","icloud.com","mail.com","protonmail.com","me.com","live.com","msn.com","ymail.com","zoho.com","pm.me","hey.com"].includes(domain)?null:domain;
}
export async function researchCompany(_email:string):Promise<null>{return null;}
