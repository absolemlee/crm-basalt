import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {getInvoiceData,listInvoiceData,manualInvoice,changeInvoice,archiveInvoice,linkInvoice,invoiceOppSearch,invoiceActivity,unavailableInvoice,invoiceFromOpp} from "@/lib/invoice-boundary";
export async function POST(req:Request,{params}:{params:Promise<{invoiceId:string}>}){const {invoiceId}=await params;return projectHandler(req,async a=>{const b=await boundedJson(req);return projectResponse(await linkInvoice(a,invoiceId,b.opportunityId,b.type));});}
