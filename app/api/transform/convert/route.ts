import {boundedMultipart,publicError} from "@/lib/public-intake-boundary";
import {publicConvert} from "@/lib/public-conversion";
import {securityRate} from "@/lib/password-reset";
import {problem,CampaignError} from "@/lib/campaign-policy";
export const maxDuration=60;
export async function POST(req:Request){try{
 if(!await securityRate("public-convert","all",100))return problem(429,"Try again later");
 const f=await boundedMultipart(req,4*1024*1024+8192,["file","from","to"]);if(typeof f.file==="string"||f.file.size>4*1024*1024)return problem(413,"Invalid file");
 let r;try{r=await publicConvert(Buffer.from(await f.file.arrayBuffer()),f.from,f.to);}catch(e){if(e instanceof CampaignError)throw e;return problem(400,"Invalid or unsupported input");}
 return new Response(new Uint8Array(r.buffer),{headers:{"Content-Type":r.mimeType,"Content-Disposition":'attachment; filename="converted'+r.extension+'"',"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"sandbox"}});
}catch(e){return publicError(e);}}
