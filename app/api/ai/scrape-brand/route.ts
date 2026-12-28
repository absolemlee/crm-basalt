import {actor,boundaryError,reply} from "@/lib/brand-boundary";
export async function POST(req:Request){try{const a=await actor(req);if(!a.isAdmin)return reply({message:"Local manager required"},403);return reply({message:"Brand research requires a verified isolated connector"},409);}catch(e){return boundaryError(e);}}
