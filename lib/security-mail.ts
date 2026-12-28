import {SESv2Client,SendEmailCommand,GetEmailIdentityCommand,CreateEmailIdentityCommand} from "@aws-sdk/client-sesv2";
import {canonicalEmail} from "@/lib/session-policy";
import {mailboxOrigin} from "@/lib/mailbox-connection";
type Config={region:string;accessKeyId:string;secretAccessKey:string;from:string;origin:string};
export function securityMailConfig(raw=process.env.UOC_SECURITY_MAIL):Config|null{
 try{
  if(!raw)return null;
  const x=JSON.parse(raw);
  if(!x||typeof x!=="object"||!/^([a-z]{2}|us-gov)-[a-z]+-\d$/.test(x.region)||typeof x.accessKeyId!=="string"||!x.accessKeyId||typeof x.secretAccessKey!=="string"||!x.secretAccessKey||canonicalEmail(x.from)!==x.from)return null;
  const origin=mailboxOrigin();if(!origin.startsWith("https:")&&!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))return null;
  return{region:x.region,accessKeyId:x.accessKeyId,secretAccessKey:x.secretAccessKey,from:x.from,origin};
 }catch{return null;}
}
const client=(c:Config)=>new SESv2Client({region:c.region,credentials:{accessKeyId:c.accessKeyId,secretAccessKey:c.secretAccessKey},maxAttempts:1});
export async function sendResetMail(c:Config,email:string,link:string){
 const sdk=client(c);try{
  const r=await sdk.send(new SendEmailCommand({FromEmailAddress:c.from,Destination:{ToAddresses:[email]},Content:{Simple:{Subject:{Data:"Account password reset"},Body:{Text:{Data:"Use this one-time link within 15 minutes to reset your password: "+link+"\nIf you did not request this, ignore this message."}}}}}),{abortSignal:AbortSignal.timeout(10000)});
  if(!r.MessageId)throw new Error("No delivery receipt");return r.MessageId;
 }finally{sdk.destroy();}
}
export async function securityIdentityStatus(c:Config,email:string){
 const sdk=client(c);try{const r=await sdk.send(new GetEmailIdentityCommand({EmailIdentity:email}),{abortSignal:AbortSignal.timeout(10000)});return r.IdentityType==="EMAIL_ADDRESS"&&r.VerifiedForSendingStatus===true?"VERIFIED":"PENDING";}
 catch(e:any){if(e?.name==="NotFoundException")return "NOT_STARTED";throw e;}finally{sdk.destroy();}
}
export async function initiateSecurityIdentity(c:Config,email:string){
 const sdk=client(c);try{await sdk.send(new CreateEmailIdentityCommand({EmailIdentity:email}),{abortSignal:AbortSignal.timeout(10000)});return true;}
 catch(e:any){if(e?.name==="AlreadyExistsException")return false;throw e;}finally{sdk.destroy();}
}
