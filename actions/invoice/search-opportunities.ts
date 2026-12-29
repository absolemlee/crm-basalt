"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {invoiceOppSearch} from "@/lib/invoice-boundary";
export async function searchOpportunities(q:string){return serverTask([] as Awaited<ReturnType<typeof invoiceOppSearch>>,a=>invoiceOppSearch(a,q));}
