import {submitInquiry,publicError} from "@/lib/public-intake-boundary";
export async function POST(req:Request){try{return await submitInquiry(req,false);}catch(e){return publicError(e);}}
