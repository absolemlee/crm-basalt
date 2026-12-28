import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {getInvoiceData,listInvoiceData,manualInvoice,changeInvoice,archiveInvoice,linkInvoice,invoiceOppSearch,invoiceActivity,unavailableInvoice,invoiceFromOpp} from "@/lib/invoice-boundary";
export const POST=(req:Request)=>projectHandler(req,async a=>projectResponse({error:a.isAdmin?"Verified private invoice extraction requires review; no documents processed":"Forbidden"},a.isAdmin?409:403));
