import {keyHandler,text} from "@/lib/v1-boundary";
import {recordCreate} from "@/lib/v1-crm-records";
import {boundedJson} from "@/lib/public-intake-boundary";
import {problem} from "@/lib/campaign-policy";
export async function POST(req:Request){return keyHandler(req,async a=>{
 const b=await boundedJson(req);if(Object.keys(b).some(k=>!["name","surname","email","phone","company","message","tag"].includes(k)))return problem(400,"Unsupported field");
 const mapped={first_name:text(b.name,128,true),last_name:text(b.surname,128,true),email:text(b.email,254,true),mobile_phone:text(b.phone,80,true),type:"Prospect",tags:[text(b.tag,80,true)],description:"Company: "+text(b.company,200,true)+"\n"+text(b.message,8000,true)};
 return recordCreate(new Request(req.url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(mapped)}),a,"contacts");
});}
