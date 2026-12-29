import sharp from "sharp";
import {parse} from "csv-parse/sync";
import {problem} from "@/lib/campaign-policy";
const formats:Record<string,"png"|"jpeg"|"webp">={PNG:"png",JPG:"jpeg",JPEG:"jpeg",WEBP:"webp"};
const max=4*1024*1024;
const scalar=(x:unknown):x is string|number|boolean|null=>x===null||typeof x==="string"&&x.length<=1024||typeof x==="number"&&Number.isFinite(x)||typeof x==="boolean";
const validHeader=(h:unknown):h is string=>typeof h==="string"&&h.length>0&&h.length<=80&&!["__proto__","prototype","constructor"].includes(h)&&!/[\u0000-\u001f]/.test(h);
const csvCell=(v:unknown)=>{let s=v==null?"":String(v);if(/^[\s]*[=+\-@]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
export async function publicConvert(input:Buffer,from:unknown,to:unknown){
 if(typeof from!=="string"||typeof to!=="string"||from.length>12||to.length>12)return problem(400,"Invalid conversion");
 from=from.toUpperCase();to=to.toUpperCase();
 if(!input.length||input.length>max)return problem(413,"File too large");
 if(Object.hasOwn(formats,from as string)&&Object.hasOwn(formats,to as string)){
  const f=formats[from as string],target=formats[to as string],opts={limitInputPixels:2000000,failOn:"error" as const,sequentialRead:true};
  const metadata=await sharp(input,opts).metadata();if(metadata.format!==f||!metadata.width||!metadata.height||metadata.width*metadata.height>2000000||(metadata.pages??1)!==1)return problem(400,"Invalid or oversized raster");
  const image=sharp(input,opts).rotate();const output=await (target==="jpeg"?image.jpeg({quality:90}):target==="png"?image.png():image.webp({quality:85})).toBuffer();
  if(output.length>max)return problem(413,"Output too large");return {buffer:output,mimeType:"image/"+target,extension:target==="jpeg"?".jpg":"."+target};
 }
 if(input.length>256*1024)return problem(413,"Data conversion limit exceeded");
 const raw=new TextDecoder("utf-8",{fatal:true}).decode(input);
 if(from==="CSV"&&to==="JSON"){
  const rows:unknown[][]=parse(raw,{skip_empty_lines:true,max_record_size:65536,to:1002});
  if(!rows.length||rows.length>1001)return problem(400,"Invalid row count");
  const [h,...data]=rows;if(h.length>50||!h.every(validHeader)||new Set(h).size!==h.length||data.some(r=>r.length!==h.length||r.some(v=>!scalar(v))))return problem(400,"Invalid table");
  const out=Buffer.from(JSON.stringify(data.map(r=>Object.fromEntries(h.map((key,i)=>[key,r[i]])))));if(out.length>max)return problem(413,"Output too large");return {buffer:out,mimeType:"application/json",extension:".json"};
 }
 if(from==="JSON"&&to==="CSV"){
  const rows=JSON.parse(raw);if(!Array.isArray(rows)||!rows.length||rows.length>1000||rows.some(r=>!r||typeof r!=="object"||Array.isArray(r)||Object.keys(r).length>50||Object.entries(r).some(([k,v])=>!validHeader(k)||!scalar(v))))return problem(400,"Invalid table");
  const h=Array.from(new Set<string>(rows.flatMap(r=>Object.keys(r))));if(!h.length||h.length>50)return problem(400,"Invalid columns");
  const out=Buffer.from([h.map(csvCell).join(","),...rows.map(r=>h.map(k=>csvCell(Object.hasOwn(r,k)?r[k]:null)).join(","))].join("\n"));
  if(out.length>max)return problem(413,"Output too large");return{buffer:out,mimeType:"text/csv",extension:".csv"};
 }
 return problem(409,"This conversion requires separate security validation");
}
