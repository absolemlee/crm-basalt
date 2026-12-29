import {requireCronAuth} from "@/lib/api-auth-guard";
import {projectResponse} from "@/lib/project-boundary";
export function GET(req:Request){const auth=requireCronAuth(req);return auth===true?projectResponse({error:"Verified tenant mailbox intake required; no email accessed"},409):auth;}
