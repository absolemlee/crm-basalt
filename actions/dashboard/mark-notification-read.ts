"use server";

import { managedSubmission } from "@/lib/form-boundary";
import { confirmActor, type DB } from "@/lib/campaign-policy";
import { prismadb } from "@/lib/prisma";
import { mailboxBrowserActor } from "@/lib/mailbox-connection";
import { isObjectId,leadScope,contactMutationScope } from "@/lib/tenant-policy";
import { revalidatePath } from "next/cache";

export const markNotificationRead = async (id: string, type: 'message' | 'form' | 'email') => {
    try {
        const actor=await mailboxBrowserActor();
        if (!actor) {
            throw new Error("Unauthorized");
        }

        const userId=actor.userId,teamId=actor.teamId;
        if (type === 'message') {
            if(!isObjectId(id))return {success:false,error:"Invalid message"};
            // Find the recipient record for this message and this user
            // Note: The ID passed is the message.id based on normalized data in get-user-messages.ts
            // But we need to update the Recipient record.

            const recipient = await prismadb.internalMessageRecipient.findFirst({
                where: {
                    message_id: id,
                    recipient_id: userId, message:{is:{team_id:teamId,status:{not:"DRAFT"}}}, OR:[{is_hidden:false},{is_hidden:null},{is_hidden:{isSet:false}}]
                }
            });

            if (recipient) {
                await prismadb.internalMessageRecipient.updateMany({
                    where: { id: recipient.id,recipient_id:userId,message:{is:{team_id:teamId,status:{not:"DRAFT"}}} },
                    data: { is_read: true }
                });
            } else {
                // If not found in internal recipients, check if it's an SMS mapped as a message
                const smsActivity = await prismadb.crm_Lead_Activities.findFirst({
                    where: { id: id, user: userId,OR:[{assigned_lead:{is:leadScope(actor)}},{assigned_contact:{is:contactMutationScope(actor)}}] }
                });
                if (smsActivity) {
                    await prismadb.crm_Lead_Activities.updateMany({
                        where: { id: smsActivity.id,user:userId,OR:[{assigned_lead:{is:leadScope(actor)}},{assigned_contact:{is:contactMutationScope(actor)}}] },
                        data: {
                            // Example flag since activity doesn't have a direct is_read field globally, we can append it to metadata
                            notes: (smsActivity.notes || "") + " [Read]"
                        } as any
                    });
                }
            }
        } else if (type === 'form') {
            if(!isObjectId(id))return {success:false,error:"Invalid submission"};
            await prismadb.$transaction(async(db:DB)=>{await confirmActor(db,actor);const {s,f}=await managedSubmission(db,actor,id,true);await db.formSubmission.updateMany({where:{id:s.id,team_id:teamId,form_id:f.id,status:"NEW",is_deleted:false},data:{status:"VIEWED"}});});
        } else if (type === 'email') {
            const email = await prismadb.crm_Emails.findFirst({
                where: { message_id: id,user_id:userId,team_id:teamId }
            });

            if (email && email.user_id === userId) {
                await prismadb.crm_Emails.updateMany({
                    where: { id: email.id,user_id:userId,team_id:teamId },
                    data: { is_read: true }
                });
            }
        }

        revalidatePath("/crm/dashboard");
        revalidatePath("/");
        return { success: true };
    } catch (error) {
        console.error("Error marking notification as read:", error);
        return { success: false, error: "Failed to mark as read" };
    }
};
