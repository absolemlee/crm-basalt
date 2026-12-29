import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {getInvoiceData,listInvoiceData,manualInvoice,changeInvoice,archiveInvoice,linkInvoice,invoiceOppSearch,invoiceActivity,unavailableInvoice,invoiceFromOpp} from "@/lib/invoice-boundary";
export const GET=(req:Request)=>projectHandler(req,async a=>projectResponse({opportunities:await invoiceOppSearch(a,new URL(req.url).searchParams.get("q")??"")}));
