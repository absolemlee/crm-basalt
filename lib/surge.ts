export * from './surge-x402';
export * from './surge-ucp';
export async function createSurgeCheckoutSession(_tenantId: string, _invoice: any, _returnUrl?: string): Promise<{id:string,url:string}|null> { return null; }
export async function getSurgePaymentStatus(_tenantId:string,_receiptId:string): Promise<{status:string,paid:boolean}|null> { return null; }
