import {actor,boundaryError,reply} from "@/lib/brand-boundary";
export async function POST(req:Request){try{await actor(req);return reply({message:"Mailbox signature sync requires verified alias and explicit scope"},409);}catch(e){return boundaryError(e);}}
