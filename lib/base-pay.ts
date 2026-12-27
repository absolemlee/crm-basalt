/** Retained type and entry points for future, explicitly authorized blockchain integration. */
export interface BaseSubscriptionPlan {
    name: string;
    amountUSDC: number;
    billingPeriod: "monthly" | "yearly";
    merchantAddress: string;
}

export async function createBaseSubscriptionIntent(_tenantId: string, _plan: BaseSubscriptionPlan): Promise<never> {
    throw new Error("Blockchain settlement disabled");
}

export async function chargeBaseSubscription(_subscriptionId: string): Promise<never> {
    throw new Error("Blockchain settlement disabled");
}
