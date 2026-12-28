import {prismadb} from "@/lib/prisma";
import {problem,CampaignError,type DB} from "@/lib/campaign-policy";
import {canonicalEmail} from "@/lib/session-policy";
import {plain} from "@/lib/brand-boundary";
import {securityRate} from "@/lib/password-reset";
import {mailboxOrigin} from "@/lib/mailbox-connection";
const headers={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
export const publicReply=(data:unknown,status=200)=>Response.json(data,{status,headers});
export const publicError=(e:unknown)=>e instanceof CampaignError?publicReply({error:e.message},e.status):publicReply({error:"Request unavailable"},503);
export async function boundedBytes(req:Request|Response,cap:number){
 const len=req.headers.get("content-length");if(len&&(!/^\d+$/.test(len)||Number(len)>cap))return problem(413,"Request too large");
 const reader=req.body?.getReader();if(!reader)return problem(400,"Missing body");
 const chunks:Uint8Array[]=[];let total=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>cap){await reader.cancel();return problem(413,"Request too large");}chunks.push(value);}}finally{reader.releaseLock();}
 return Buffer.concat(chunks);
}
export async function boundedJson(req:Request,cap=32768){
 if(!/^application\/json(?:;|$)/i.test(req.headers.get("content-type")||""))return problem(400,"Expected JSON");
 const raw=await boundedBytes(req,cap);
 try{const v=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw));if(v&&typeof v==="object"&&!Array.isArray(v))return v as Record<string,unknown>;}catch{}
 return problem(400,"Invalid JSON");
}
export async function boundedMultipart(req:Request,cap:number,keys:string[]){
 const type=req.headers.get("content-type")||"";if(!type.startsWith("multipart/form-data;")||type.length>256)return problem(400,"Expected multipart form");
 const raw=await boundedBytes(req,cap);
 let form:FormData;try{form=await new Response(new Uint8Array(raw),{headers:{"content-type":type}}).formData();}catch{return problem(400,"Invalid form");}
 const out:Record<string,FormDataEntryValue>=Object.create(null);
 for(const [k,v] of Array.from(form.entries())){if(!keys.includes(k)||Object.hasOwn(out,k))return problem(400,"Unexpected or duplicate field");out[k]=v;}
 if(keys.some(k=>!Object.hasOwn(out,k)))return problem(400,"Missing field");return out;
}
const checked=(v:unknown,max:number,required=false)=>{if(v==null&&!required)return "";if(typeof v!=="string"||plain(v,max)!==v||(required&&!v.trim()))return problem(400,"Invalid field");return v.trim();};
function intakeOrigin(req:Request){const origin=req.headers.get("origin");if(req.headers.get("sec-fetch-site")==="cross-site"||(origin&&origin!==mailboxOrigin()))return problem(403,"Cross-origin submission denied");}
export async function captchaProof(token:unknown,action:string,send:typeof fetch=fetch){
 const site=process.env.NEXT_PUBLIC_CLOUDFLARE_TURNSTILE_SITE_KEY,secret=process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY;
 if(!site&&!secret)return;
 if(!site||!secret)return problem(503,"Verification unavailable");
 if(typeof token!=="string"||!token||token.length>2048)return problem(400,"Verification required");
 let result:Record<string,unknown>;
 try{
  const r=await send("https://challenges.cloudflare.com/turnstile/v0/siteverify",{method:"POST",body:new URLSearchParams({secret,response:token}),redirect:"error",signal:AbortSignal.timeout(5000)});
  if(!r.ok)return problem(503,"Verification unavailable");result=JSON.parse((await boundedBytes(r,8192)).toString("utf8"));
 }catch{return problem(503,"Verification unavailable");}
 const now=Date.now(),ts=typeof result?.challenge_ts==="string"?Date.parse(result.challenge_ts):NaN;
 if(result?.success!==true||result.hostname!==new URL(mailboxOrigin()).hostname||result.action!==action||!Number.isFinite(ts)||ts<now-300000||ts>now+30000)return problem(400,"Verification failed");
}
export async function submitInquiry(req:Request,enterprise:boolean){
 intakeOrigin(req);const b=await boundedJson(req),allowed=enterprise?["name","email","company","size","seats","interest","comments","turnstile_token"]:["name","email","subject","message","source","company","turnstile_token"];
 if(Object.keys(b).some(k=>!allowed.includes(k)))return problem(400,"Unexpected field");
 const source=enterprise?"ENTERPRISE":b.source==="PRICING"?"PRICING":b.source==null||b.source==="SUPPORT"?"SUPPORT":problem(400,"Invalid source");
 const name=checked(b.name,128,true),email=canonicalEmail(b.email);if(!email)return problem(400,"Invalid email");
 let subject:string,message:string;
 if(enterprise){
  const company=checked(b.company,200,true),size=checked(b.size,100),seats=checked(b.seats,100),comments=checked(b.comments,8000);
  if(b.interest!=null&&(!Array.isArray(b.interest)||b.interest.length>15))return problem(400,"Invalid interests");
  const interests=(Array.isArray(b.interest)?b.interest:[]).map(x=>checked(x,100,true));
  subject="Enterprise inquiry";message=["Company: "+company,"Size: "+size,"Seats: "+seats,"Interests: "+interests.join(", "),comments].join("\n");
 }else{subject=checked(b.subject,200)||"Support inquiry";message=checked(b.message,10000,true);const company=checked(b.company,200);if(company)message="Company: "+company+"\n"+message;}
 if(!await securityRate("public-inquiry-global","all",250)||!await securityRate("public-inquiry-email",email,5))return problem(429,"Try again later");
 await captchaProof(b.turnstile_token,source.toLowerCase());
 await prismadb.$transaction(async(db:DB)=>{const t=await db.supportTicket.create({data:{name,email,subject,message,source,status:"NEW"}});await db.systemActivity.create({data:{action:"PUBLIC_INQUIRY_QUEUED",resource:t.id}});});
 return publicReply({received:true,review:"queued"},202);
}
