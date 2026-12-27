"use client";

import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";

interface PaymentModalProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    url: string;
    amount: string | null;
    currency: string | null;
    invoiceId?: string;
}

/** Legacy external checkout is intentionally unavailable during UOC Phase 2. */
export const PaymentModal = ({ open, onOpenChange }: PaymentModalProps) => (
    <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent>
            <DialogHeader>
                <DialogTitle>Legacy checkout unavailable</DialogTitle>
                <DialogDescription>Blockchain settlement is disabled. No payment has been initiated.</DialogDescription>
            </DialogHeader>
        </DialogContent>
    </Dialog>
);
