import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {getInvoiceData,listInvoiceData,manualInvoice,changeInvoice,archiveInvoice,linkInvoice,invoiceOppSearch,invoiceActivity,unavailableInvoice,invoiceFromOpp} from "@/lib/invoice-boundary";
type P={params:Promise<{invoiceId:string}>};
export async function GET(req:Request,{params}:P){const {invoiceId}=await params;return projectHandler(req,async a=>projectResponse({invoice:await getInvoiceData(a,invoiceId)}));}
export async function PATCH(req:Request,{params}:P){const {invoiceId}=await params;return projectHandler(req,async a=>projectResponse(await changeInvoice(a,invoiceId,await boundedJson(req))));}
export async function DELETE(req:Request,{params}:P){const {invoiceId}=await params;return projectHandler(req,a=>archiveInvoice(a,invoiceId));}
