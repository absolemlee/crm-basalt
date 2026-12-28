import {actor,reply,boundaryError} from "@/lib/brand-boundary";
export async function POST(req:Request){try{await actor(req);return reply({ok:false,forwarded:false,error:"Voice prompt forwarding requires a verified tenant transport"},409);}catch(e){return boundaryError(e);}}
