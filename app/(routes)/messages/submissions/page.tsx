import React, { Suspense } from "react";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import Container from "../../components/ui/Container";
import SuspenseLoading from "@/components/loadings/suspense";
import { mailboxBrowserActor } from "@/lib/mailbox-connection";
import { listForms,listSubmissions } from "@/lib/form-boundary";
import { FormSubmissionsView } from "./components/FormSubmissionsView";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";

const FormSubmissionsPage = async ({ params, searchParams }: { params: Promise<{}>, searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) => {
    const session = await getServerSession(authOptions);

    if (!session) {
        redirect("/");
    }

    const a=await mailboxBrowserActor();if(!a)redirect("/");
    const query=await searchParams;
    const filter=typeof query.form==="string"&&query.form!=="all"?query.form:undefined;
    const forms=await listForms(a);
    const submissions=await listSubmissions(a,filter).catch(()=>[]);
    return (
        <Container
            title="Form Submissions"
            description="View and manage form submissions from your website forms"
        >
            <div className="mb-4">
                <Link href={`/messages`}>
                    <Button variant="ghost" size="sm" className="gap-2">
                        <ArrowLeft className="h-4 w-4" />
                        Back to Messages
                    </Button>
                </Link>
            </div>
            <Suspense fallback={<SuspenseLoading />}>
                <FormSubmissionsView
                    submissions={submissions as any}
                    forms={forms.map(f=>({id:f.id,name:f.name,slug:f.slug}))}
                    initialFormId={typeof (await searchParams).form === 'string' ? (await searchParams).form as string : "all"}
                />
            </Suspense>
        </Container>
    );
};

export default FormSubmissionsPage;
