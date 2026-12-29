"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {crmSelectors} from "@/lib/browser-crm";
export const getAllCrmData=async()=>serverTask({users:[],accounts:[],contacts:[],leads:[],opportunities:[],contracts:[],saleStages:[],saleTypes:[],campaigns:[],industries:[],boards:[]} as any,a=>crmSelectors(a));
