import {serverTask} from "@/lib/project-task-boundary";
import {listInvoiceData} from "@/lib/invoice-boundary";
export const getInvoices=()=>serverTask([] as Awaited<ReturnType<typeof listInvoiceData>>,a=>listInvoiceData(a));
