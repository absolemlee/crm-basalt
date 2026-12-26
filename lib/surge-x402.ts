export interface X402Challenge { token:string; network:string; amount:string; recipient:string; lockId:string; }
export function create402Challenge(_tenantId:string,_amount:string,_resourceId:string): X402Challenge|null { return null; }
export async function validate402Payment(_proof:string,_expectedAmount:string,_recipient:string): Promise<boolean> { return false; }
