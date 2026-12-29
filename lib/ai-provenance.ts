import {createHash,createHmac,randomUUID,timingSafeEqual} from "node:crypto";
const MARKER=Buffer.from("BASALT_AI_SIG_V2"),DOMAIN=Buffer.from("UOC-PROVENANCE-V2\0"),MAX_FILE=4*1024*1024,MAX_META=1024;
export const PROVENANCE_CONSTANTS={PROVIDER:"BasaltHQ",SIGNATURE_MARKER:MARKER};
type Meta={version:2;provider:"BasaltHQ";model:string;timestamp:string;uuid:string;keyId:string;contentSha256:string};
const modelPart=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9._-]{1,80}$/.test(v);
function keys(){
 const raw=process.env.UOC_PROVENANCE_KEYS;
 if(!raw||raw.length>4096)throw Error("Provenance key ring unavailable");
 const ring=JSON.parse(raw);
 if(!ring||typeof ring!=="object"||Array.isArray(ring)||!Object.keys(ring).length||Object.keys(ring).length>8||Object.entries(ring).some(([id,key])=>!modelPart(id)||typeof key!=="string"||!(/^[a-f0-9]{64}$/i.test(key))||/^([a-f0-9])\1{63}$/i.test(key)))throw Error("Invalid provenance key ring");
 return ring as Record<string,string>;
}
const key=(id:string,ring:Record<string,string>)=>Object.hasOwn(ring,id)?Buffer.from(ring[id],"hex"):null;
export function provenanceAvailable(){try{keys();return true;}catch{return false;}}
const sha=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
const mac=(k:Buffer,content:Buffer,meta:Buffer,length:Buffer)=>createHmac("sha256",k).update(DOMAIN).update(content).update(meta).update(length).update(MARKER).digest();
function validMeta(m:any):m is Meta{
 return m&&Object.keys(m).sort().join(",")==="contentSha256,keyId,model,provider,timestamp,uuid,version"&&m.version===2&&m.provider==="BasaltHQ"&&typeof m.model==="string"&&/^[A-Za-z0-9._-]{3,161}$/.test(m.model)&&modelPart(m.keyId)&&typeof m.timestamp==="string"&&/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$/.test(m.timestamp)&&Number.isFinite(Date.parse(m.timestamp))&&Date.parse(m.timestamp)<=Date.now()+30000&&typeof m.uuid==="string"&&/^[a-f0-9-]{36}$/.test(m.uuid)&&typeof m.contentSha256==="string"&&/^[a-f0-9]{64}$/.test(m.contentSha256);
}
export function createLatentMetadata(modelName:string,modelVersion:string){
 if(!modelPart(modelName)||!modelPart(modelVersion))throw Error("Invalid model label");
 return {provider:"BasaltHQ" as const,model:modelName+"-"+modelVersion,timestamp:new Date().toISOString(),uuid:randomUUID()};
}
/** Internal trusted-pipeline signing primitive. No public signing route and no claim that arbitrary bytes are AI generated. */
export function injectLatentMetadata(content:Buffer,modelName:string,modelVersion:string):Buffer{
 const ring=keys(),keyId=process.env.UOC_PROVENANCE_ACTIVE_KEY||"",k=key(keyId,ring);
 if(!k||!content.length||content.length>MAX_FILE||content.subarray(-MARKER.length).equals(MARKER))throw Error("Provenance signing unavailable");
 const meta:Meta={version:2,...createLatentMetadata(modelName,modelVersion),keyId,contentSha256:sha(content)};
 const json=Buffer.from(JSON.stringify(meta)),length=Buffer.alloc(4);length.writeUInt32BE(json.length);
 const result=Buffer.concat([content,json,mac(k,content,json,length),length,MARKER]);if(result.length>MAX_FILE)throw Error("Provenance file too large");return result;
}
export function verifyLatentMetadata(file:Buffer){
 const fail={isBasaltGenerated:false as const,reason:"No valid content-bound provenance signature."};
 try{
  if(file.length>MAX_FILE||file.length<=MARKER.length+36||!file.subarray(-MARKER.length).equals(MARKER))return fail;
  const end=file.length-MARKER.length,length=file.subarray(end-4,end),n=length.readUInt32BE(),sigEnd=end-4,sigStart=sigEnd-32,metaStart=sigStart-n;
  if(n<=0||n>MAX_META||metaStart<1)return fail;
  const content=file.subarray(0,metaStart),json=file.subarray(metaStart,sigStart),signature=file.subarray(sigStart,sigEnd);
  const m=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(json));if(!validMeta(m))return fail;
  const k=key(m.keyId,keys());if(!k||!timingSafeEqual(signature,mac(k,content,json,length))||m.contentSha256!==sha(content))return fail;
  return {isBasaltGenerated:true as const,metadata:m};
 }catch{return fail;}
}
