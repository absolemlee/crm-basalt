import {prismadb} from "@/lib/prisma";
import {publicForm,publicView} from "@/lib/form-boundary";
import {reply,boundaryError} from "@/lib/brand-boundary";
export async function GET(_req:Request,{params}:{params:Promise<{slug:string}>}){try{return reply(publicView(await publicForm(prismadb,(await params).slug)));}catch(e){return boundaryError(e);}}
