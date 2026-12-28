import {serverTask} from "@/lib/project-task-boundary";
import {listInvoiceData} from "@/lib/invoice-boundary";
export const getUserInvoices=(id:string)=>serverTask([] as Awaited<ReturnType<typeof listInvoiceData>>,a=>listInvoiceData(a,id));
