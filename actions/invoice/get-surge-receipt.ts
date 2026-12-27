"use server";

/** Legacy settlement integration is retired. Historical invoices use local records. */
export async function getSurgeReceipt(_invoiceId: string): Promise<null> {
    return null;
}
