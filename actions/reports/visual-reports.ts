"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {visualPreview} from "@/lib/scoped-insights";
import {saveVisual} from "@/lib/report-boundary";
export async function runVisualReport(config:{objectType:string;fields:string[];filters:{field:string;operator:string;value:string}[];chartType:string}){return serverTask<{success:boolean;data?:any[];partial?:boolean;error?:string}>({success:false,error:"Report configuration or access unavailable"},a=>visualPreview(a,config));}
export async function saveVisualReport(config:{title:string;objectType:string;fields:string[];filters:any;chartType:string;content:string}){return serverTask<{success:boolean;reportId?:string;error?:string}>({success:false,error:"Report configuration or access unavailable"},a=>saveVisual(a,config));}
