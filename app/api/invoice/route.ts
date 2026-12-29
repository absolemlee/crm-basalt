import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {getInvoiceData,listInvoiceData,manualInvoice,changeInvoice,archiveInvoice,linkInvoice,invoiceOppSearch,invoiceActivity,unavailableInvoice,invoiceFromOpp} from "@/lib/invoice-boundary";
export const GET=(req:Request)=>projectHandler(req,async a=>projectResponse({invoices:await listInvoiceData(a)}));
export const POST=(req:Request)=>projectHandler(req,async a=>projectResponse(await manualInvoice(a,await boundedJson(req)),201));
