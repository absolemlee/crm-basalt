export interface SurgeChargeParams {
    vault_token: string;
    amount: number;
    currency?: string;
    token?: string; // e.g. "USDC"
    network?: string; // e.g. "base"
    recipient: string; // Merchant wallet
    description?: string;
}

export interface SurgeChargeResponse {
    success: boolean;
    transaction_id?: string;
    status: "success" | "pending" | "failed";
    error?: string;
}

export async function getWalletBalance(_address:string,_token="USDC",_network="base"): Promise<number> { throw new Error("Blockchain settlement disabled"); }
export async function chargeFromWallet(_params:{from_address:string;amount:number;token:string;network:string;recipient:string;description?:string}): Promise<SurgeChargeResponse> { return {success:false,status:"failed",error:"Blockchain settlement disabled"}; }
export async function chargeVaultedCard(_params:SurgeChargeParams): Promise<SurgeChargeResponse> { return {success:false,status:"failed",error:"Blockchain settlement disabled"}; }
