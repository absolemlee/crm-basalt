import {requireCronAuth} from "@/lib/api-auth-guard";
import {projectResponse} from "@/lib/project-boundary";
import {scheduleTick} from "@/lib/report-boundary";
export async function POST(req:Request){const auth=requireCronAuth(req);if(auth!==true)return auth;try{return projectResponse({success:true,...await scheduleTick()});}catch{return projectResponse({error:"Report review unavailable"},503);}}
