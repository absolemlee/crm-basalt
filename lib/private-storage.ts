import {createHash,randomBytes} from "node:crypto";
import {S3Client,PutObjectCommand,GetObjectCommand} from "@aws-sdk/client-s3";
import {NextResponse} from "next/server";
import sharp from "sharp";
import {prismadb} from "@/lib/prisma";
import {browserCampaignActor,campaignBody,campaignError,confirmActor,problem,type DB} from "@/lib/campaign-policy";
import {isObjectId} from "@/lib/tenant-policy";
import {mailboxOrigin} from "@/lib/mailbox-connection";
import type {MailboxActor} from "@/lib/mailbox-sync";
import {checkTeamQuota} from "@/lib/quota-service";
import {canReadLinkedFile,linkDocumentTx,projectAccess} from "@/lib/project-document-policy";
const MAX=4*1024*1024;
const privateHeaders={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"};
type Binding={endpoint:string;bucket:string;region:string;accessKeyId:string;secretAccessKey:string;dailyBytes:number;namespace:string};
type Upload={name:string;mime:string;buffer:Buffer};
type Put=(config:Binding,key:string,input:Upload)=>Promise<void>;
type Read=(config:Binding,key:string)=>Promise<Buffer>;
const sha=(v:Buffer|string)=>createHash("sha256").update(v).digest("hex");
export function storageBinding(team:string,raw=process.env.UOC_STORAGE_MAP):Binding|null{
    try{
        const map=JSON.parse(raw||"{}");
        if(!map||typeof map!=="object"||Array.isArray(map))return null;
        const used=new Set<string>(),identities=new Set<string>();
        let result:Binding|null=null;
        for(const [id,value] of Object.entries(map)){
            const v=value as any;
            if(!isObjectId(id)||!v||typeof v!=="object"||typeof v.endpoint!=="string"||typeof v.bucket!=="string"||typeof v.region!=="string"||typeof v.accessKeyId!=="string"||typeof v.secretAccessKey!=="string")return null;
            const u=new URL(v.endpoint);
            if(u.protocol!=="https:"||u.username||u.password||u.port||u.pathname!=="/"||u.search||u.hash||!/^([a-z0-9-]+\.)+[a-z]{2,}$/i.test(u.hostname)||!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(v.bucket)||!/^[a-z0-9-]{2,40}$/.test(v.region)||!v.accessKeyId||!v.secretAccessKey||!Number.isSafeInteger(v.dailyBytes)||v.dailyBytes<1||v.dailyBytes>100*1024*1024)return null;
            const target=u.origin+"/"+v.bucket,identity=sha(v.accessKeyId);
            if(used.has(target)||identities.has(identity))return null;
            used.add(target);identities.add(identity);
            const namespace=sha(JSON.stringify([u.origin,v.bucket,v.region]));
            if(id===team)result={endpoint:u.origin,bucket:v.bucket,region:v.region,accessKeyId:v.accessKeyId,secretAccessKey:v.secretAccessKey,dailyBytes:v.dailyBytes,namespace};
        }
        return result;
    }catch{return null;}
}
export const assetKey=(team:string,owner:string)=>"uoc-private/"+team+"/"+owner+"/"+randomBytes(24).toString("hex");
export const validAssetKey=(key:unknown):key is string=>typeof key==="string"&&/^uoc-private\/[a-f0-9]{24}\/[a-f0-9]{24}\/[a-f0-9]{48}$/.test(key);
const assetURL=(key:string)=>"/api/media/"+key;
export function keyFromReference(input:unknown):string|null{
    if(validAssetKey(input))return input;
    if(typeof input!=="string"||input.length>300)return null;
    if(input.startsWith("/api/media/"))return validAssetKey(input.slice(11))?input.slice(11):null;
    try{const u=new URL(input);return u.origin===mailboxOrigin()&&!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname.startsWith("/api/media/")&&validAssetKey(u.pathname.slice(11))?u.pathname.slice(11):null;}catch{return null;}
}
const client=(c:Binding)=>new S3Client({endpoint:c.endpoint,region:c.region,forcePathStyle:true,maxAttempts:1,credentials:{accessKeyId:c.accessKeyId,secretAccessKey:c.secretAccessKey}});
const putObject:Put=async(c,key,input)=>{
    const sdk=client(c);try{await sdk.send(new PutObjectCommand({Bucket:c.bucket,Key:key,Body:input.buffer,ContentType:input.mime,IfNoneMatch:"*"}),{abortSignal:AbortSignal.timeout(12000)});}finally{sdk.destroy();}
};
const readObject:Read=async(c,key)=>{
    const sdk=client(c);try{
        const response=await sdk.send(new GetObjectCommand({Bucket:c.bucket,Key:key}),{abortSignal:AbortSignal.timeout(12000)});
        if(!response.Body||!Number.isSafeInteger(response.ContentLength)||response.ContentLength!>MAX)return problem(503,"Stored file unavailable");
        const chunks:Buffer[]=[];let total=0;
        for await(const chunk of response.Body as AsyncIterable<Uint8Array>){const part=Buffer.from(chunk);total+=part.length;if(total>MAX)return problem(503,"Stored file unavailable");chunks.push(part);}
        return Buffer.concat(chunks);
    }finally{sdk.destroy();}
};
export async function validatedFile(file:File,avatar=false):Promise<Upload>{
    if(!file||typeof file.arrayBuffer!=="function"||!Number.isSafeInteger(file.size)||file.size<1||file.size>MAX)return problem(400,"File must be 1 byte to 4 MiB");
    const source=Buffer.from(await file.arrayBuffer());
    let name=(file.name||"file").replace(/[^A-Za-z0-9._-]/g,"_").slice(0,100);
    if(!name||name.startsWith("."))name="file";
    const mime=file.type.toLowerCase(),ext=name.split(".").pop()?.toLowerCase();
    if(["image/jpeg","image/png","image/webp","image/gif"].includes(mime)){
        if(!({ "image/jpeg":["jpg","jpeg"],"image/png":["png"],"image/webp":["webp"],"image/gif":["gif"] } as Record<string,string[]>)[mime].includes(ext||""))return problem(400,"MIME and extension mismatch");
        try{
            const image=sharp(source,{limitInputPixels:16000000,failOn:"warning",animated:false});
            const meta=await image.metadata();
            if(meta.format!==mime.slice(6)||!meta.width||!meta.height||meta.width*meta.height>16000000)return problem(400,"Image content does not match type");
            const buffer=await image.resize(avatar?500:1920,avatar?500:1920,{fit:avatar?"cover":"inside",withoutEnlargement:true}).jpeg({quality:85}).toBuffer();
            if(buffer.length>MAX)return problem(400,"Processed image too large");
            return{name:name.replace(/\.[^.]+$/,"")+".jpg",mime:"image/jpeg",buffer};
        }catch{return problem(400,"Invalid raster image");}
    }
    if(avatar)return problem(400,"Raster image required");
    if(mime==="application/pdf"&&ext==="pdf"&&source.subarray(0,5).toString()==="%PDF-")return{name,mime,buffer:source};
    if(mime==="text/plain"&&ext==="txt"){try{new TextDecoder("utf-8",{fatal:true}).decode(source);if(source.includes(0))return problem(400,"Invalid text");return{name,mime,buffer:source};}catch{return problem(400,"Invalid text");}}
    return problem(400,"Unsupported file type; use raster image, PDF or UTF-8 text");
}
async function multipart(req:Request,avatar:boolean){
    const length=Number(req.headers.get("content-length"));
    if(!Number.isSafeInteger(length)||length<1||length>MAX+65536)return problem(413,"Bounded upload length required");
    if(!req.headers.get("content-type")?.startsWith("multipart/form-data;"))return problem(400,"Multipart file required");
    if(!req.body)return problem(400,"Multipart body required");
    const reader=req.body.getReader(),chunks:Uint8Array[]=[];let total=0;
    try{while(true){const next=await reader.read();if(next.done)break;total+=next.value.length;if(total>length||total>MAX+65536){await reader.cancel();return problem(413,"Upload too large");}chunks.push(next.value);}}finally{reader.releaseLock();}
    if(total!==length)return problem(400,"Upload length mismatch");
    const form=await new Response(new Uint8Array(Buffer.concat(chunks)),{headers:{"content-type":req.headers.get("content-type")!}}).formData();
    const files=form.getAll("file");
    if(files.length!==1||typeof files[0]==="string")return problem(400,"One file required");
    return validatedFile(files[0],avatar);
}
function binding(a:MailboxActor){return storageBinding(a.teamId)||problem(409,"Private tenant storage is not configured");}
export async function storePrivateAsset(a:MailboxActor,input:Upload,purpose:"DOCUMENT"|"AVATAR",put:Put=putObject,projectId?:string){
    const cfg=binding(a),key=assetKey(a.teamId,a.userId),digest=sha(input.buffer),bytes=input.buffer.length;
    if(!bytes||bytes>MAX)return problem(400,"Invalid upload size");
    await confirmActor(prismadb,a);
    if(projectId){if(purpose!=="DOCUMENT")return problem(400,"Project document required");await projectAccess(prismadb,a,projectId,true);}
    const quota=await checkTeamQuota(a.teamId,"STORAGE",a.userId);
    if(!quota.allowed)return problem(403,"Storage quota exceeded");
    const asset=await prismadb.$transaction(async(db:DB)=>{
        await confirmActor(db,a);
        const day=new Date().toISOString().slice(0,10),limit=cfg.dailyBytes;
        if(bytes>limit)return problem(429,"Daily storage limit reached");
        await db.uocStorageDay.upsert({where:{teamId_day:{teamId:a.teamId,day}},create:{teamId:a.teamId,day,bytes:0},update:{}});
        const increment=await db.uocStorageDay.updateMany({where:{teamId:a.teamId,day,bytes:{lte:limit-bytes}},data:{bytes:{increment:bytes}}});
        if(increment.count!==1)return problem(429,"Daily storage limit reached");
        return db.uocStoredAsset.create({data:{teamId:a.teamId,ownerId:a.userId,objectKey:key,namespace:cfg.namespace,purpose,state:"PENDING",mime:input.mime,bytes,digest,name:input.name}});
    });
    try{
        await confirmActor(prismadb,a);
        if(binding(a).namespace!==cfg.namespace)return problem(409,"Storage binding changed");
        await put(cfg,key,input);
        return await prismadb.$transaction(async(db:DB)=>{
            await confirmActor(db,a);
            if(binding(a).namespace!==cfg.namespace)return problem(409,"Storage binding changed");
            let document=null;
            const url=assetURL(key);
            if(purpose==="DOCUMENT")document=await db.documents.create({data:{team_id:a.teamId,created_by_user:a.userId,createdBy:a.userId,assigned_user:a.userId,document_name:input.name,document_file_mimeType:input.mime,document_file_url:url,key,hash:digest,size:bytes,status:"ACTIVE",tasksIDs:[]}});
            else {
                const updated=await db.users.updateMany({where:{id:a.userId,team_id:a.teamId,session_version:a.version},data:{avatar:url}});
                if(updated.count!==1)return problem(401,"Actor unavailable");
            }
            const claimed=await db.uocStoredAsset.updateMany({where:{id:asset.id,state:"PENDING",teamId:a.teamId,ownerId:a.userId},data:{state:"READY",documentId:document?.id}});
            if(claimed.count!==1)return problem(409,"Upload claim unavailable");
            if(projectId&&document){const result=await linkDocumentTx(db,a,projectId,document.id);document=result.doc;}
            await db.systemActivity.create({data:{team_id:a.teamId,userId:a.userId,resource:asset.id,action:"PRIVATE_ASSET_CREATED"}});
            return{url,document};
        });
    }catch{
        await prismadb.uocStoredAsset.updateMany({where:{id:asset.id,state:"PENDING"},data:{state:"REVIEW_REQUIRED"}});
        return problem(503,"Upload outcome requires review; no file was enabled");
    }
}
export async function uploadPrivate(req:Request,purpose:"DOCUMENT"|"AVATAR",projectId?:string){
    try{
        const a=await browserCampaignActor(req);
        const context=new URL(req.url).searchParams.get("context");
        if(context&&context!=="document"&&context!=="avatar")return problem(409,"Specialized upload processing requires verified authorization");
        if(projectId!==undefined)await projectAccess(prismadb,a,projectId,true);
        const input=await multipart(req,purpose==="AVATAR");
        const result=await storePrivateAsset(a,input,purpose,putObject,projectId);
        return NextResponse.json(purpose==="AVATAR"?{success:true,avatar:result.url}:{ok:true,document:result.document},{status:purpose==="AVATAR"?200:201,headers:privateHeaders});
    }catch(e){return campaignError(e);}
}
export async function authorizedAsset(a:MailboxActor,key:unknown){
    await confirmActor(prismadb,a);
    if(!validAssetKey(key)||key.split("/")[1]!==a.teamId)return problem(404,"File unavailable");
    const asset=await prismadb.uocStoredAsset.findFirst({where:{teamId:a.teamId,objectKey:key,state:"READY"}});
    if(!asset||key.split("/")[2]!==asset.ownerId)return problem(404,"File unavailable");
    if(asset.purpose==="DOCUMENT"){
        if(!asset.documentId)return problem(404,"File unavailable");
        const doc=await prismadb.documents.findFirst({where:{id:asset.documentId,team_id:a.teamId,key,status:"ACTIVE",created_by_user:asset.ownerId}});
        if(!doc||(!a.isAdmin&&asset.ownerId!==a.userId&&!await canReadLinkedFile(prismadb,a,doc,asset)))return problem(404,"File unavailable");
    }else if(asset.purpose==="AVATAR"){
        if(!await prismadb.users.findFirst({where:{id:asset.ownerId,team_id:a.teamId,userStatus:"ACTIVE",avatar:assetURL(key)},select:{id:true}}))return problem(404,"File unavailable");
    }else return problem(404,"File unavailable");
    const cfg=binding(a);if(cfg.namespace!==asset.namespace)return problem(409,"File storage requires review");
    return{asset,cfg};
}
export async function assetBytes(a:MailboxActor,key:unknown,read:Read=readObject){
    const {asset,cfg}=await authorizedAsset(a,key);
    const buffer=await read(cfg,asset.objectKey);
    if(buffer.length!==asset.bytes||buffer.length>MAX||sha(buffer)!==asset.digest)return problem(503,"Stored file integrity check failed");
    await authorizedAsset(a,key);
    return {asset,buffer};
}
export async function mediaResponse(req:Request,key:unknown){
    try{
        const a=await browserCampaignActor(req,false),{asset,buffer}=await assetBytes(a,key);
        const inline=asset.purpose==="AVATAR"&&asset.mime==="image/jpeg";
        return new Response(new Uint8Array(buffer),{headers:{...privateHeaders,"Content-Type":inline?"image/jpeg":"application/octet-stream","Content-Disposition":(inline?"inline":"attachment")+'; filename="'+asset.name.replace(/[^A-Za-z0-9._-]/g,"_")+'"',"Content-Security-Policy":"default-src 'none'; sandbox"}});
    }catch(e){return campaignError(e);}
}
export async function fileLink(req:Request,redirect=false){
    try{
        const a=await browserCampaignActor(req,!redirect);
        const b=redirect?{url:new URL(req.url).searchParams.get("url")}:await campaignBody(req);
        const key=keyFromReference(b.key??b.url);
        if(!key)return problem(404,"File unavailable; legacy or external file requires review");
        await authorizedAsset(a,key);
        const url=assetURL(key);
        // Never mint a transferable bucket credential. Each download is freshly authorized.
        return redirect?new Response(null,{status:302,headers:{...privateHeaders,Location:url}}):NextResponse.json({url,key},{headers:privateHeaders});
    }catch(e){return campaignError(e);}
}
