import { mailboxBrowserActor } from "@/lib/mailbox-connection";
import { managedForm,listSubmissions } from "@/lib/form-boundary";
import React, { Suspense } from "react";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import Container from "../../../../components/ui/Container";
import SuspenseLoading from "@/components/loadings/suspense";
import { prismadb } from "@/lib/prisma";
import { FormSubmissionsView } from "../../../submissions/components/FormSubmissionsView";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ExportButton } from "./components/ExportButton";

const SingleFormSubmissionsPage = async ({ params, searchParams }: { params: Promise<{ formId: string }>, searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) => {
    const { formId } = await params;
    const session = await getServerSession(authOptions);

    if (!session) {
        redirect("/");
    }

    const a=await mailboxBrowserActor();if(!a)redirect("/");
    const form=await managedForm(prismadb,a,formId).catch(()=>null);
    if(!form)redirect("/messages/forms");
    const submissions=await listSubmissions(a,formId,100,false);
    return (
        <Container
            title={`Submissions: ${form.name}`}
            description={`View and manage submissions for ${form.name}`}
        >
            <div className="mb-4 flex items-center justify-between">
                <Link href={`/messages/forms`}>
                    <Button variant="ghost" size="sm" className="gap-2">
                        <ArrowLeft className="h-4 w-4" />
                        Back to Forms
                    </Button>
                </Link>
                <ExportButton formId={formId} />
            </div>
            <Suspense fallback={<SuspenseLoading />}>
                <FormSubmissionsView
                    submissions={submissions as any}
                    forms={[{id:form.id,name:form.name,slug:form.slug}]} // Pass only this form
                    initialFormId={formId}
                    disableFormSelect={true} // Add this prop to view next
                />
            </Suspense>
        </Container>
    );
};

export default SingleFormSubmissionsPage;
