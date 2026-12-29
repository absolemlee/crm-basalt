import {verifyLatentMetadata,provenanceAvailable} from "@/lib/ai-provenance";
import {boundedMultipart,publicError,publicReply} from "@/lib/public-intake-boundary";
import {problem} from "@/lib/campaign-policy";
import {securityRate} from "@/lib/password-reset";
export async function POST(req:Request){try{
 if(!provenanceAvailable())return problem(503,"Provenance verification unavailable");
 if(!await securityRate("public-provenance","all",200))return problem(429,"Try again later");
 const form=await boundedMultipart(req,4*1024*1024+8192,["file"]),file=form.file;
 if(typeof file==="string"||!file.size||file.size>4*1024*1024)return problem(400,"Invalid file");
 const result=verifyLatentMetadata(Buffer.from(await file.arrayBuffer()));
 if(!result.isBasaltGenerated)return publicReply({success:true,verified:false,message:"No valid content-bound signature; origin is unverified."},404);
 return publicReply({success:true,verified:true,provenance:result.metadata,message:"The configured issuer signed these exact file bytes. This is an integrity attestation, not independent proof of AI generation."});
}catch(e){return publicError(e);}}
