import React, { Suspense } from "react";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import Container from "../../components/ui/Container";
import SuspenseLoading from "@/components/loadings/suspense";
import { prismadb } from "@/lib/prisma";
import { FormBuilderView } from "./components/FormBuilderView";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { mailboxBrowserActor } from "@/lib/mailbox-connection";
import { listForms } from "@/lib/form-boundary";
import { projectAccess } from "@/lib/project-document-policy";
import { LearnLink } from "@/components/ui/LearnLink";

const FormsPage = async () => {
    const session = await getServerSession(authOptions);

    if (!session) {
        redirect("/");
    }

    const a=await mailboxBrowserActor();if(!a)redirect("/");
    const forms=await listForms(a);
    const candidates=await prismadb.boards.findMany({where:{team_id:a.teamId},select:{id:true,title:true},take:100,orderBy:{title:"asc"}});
    const projects=[];for(const p of candidates){try{await projectAccess(prismadb,a,p.id,true);projects.push(p);}catch{}}
    const teamCaptchaConfig=null; // Do not serialize credentials; provider configuration pending verification.
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || process.env.VERCEL_URL || "https://yourdomain.com";

    return (
        <Container
            title="Form Builder"
            description="Create and manage lead capture forms for your websites"
        >
            <LearnLink
                tab="forms"
                overviewTitle="LeadGen Form Builder"
                overviewWhat="A drag-and-drop tool for creating secure, branded forms to embed on your external websites and landing pages."
                overviewWhy="Direct manual entry of leads is slow. These forms allow prospects to self-onboard, with data flowing directly into your CRM Lists while being protected by team-wide CAPTCHA settings."
                overviewHow="Create a new form, define your required fields (Name, Email, etc.), and associate it with a 'Board' for automatic task generation upon submission."
            />
            <div className="mb-4">
                <Link href={`/messages`}>
                    <Button variant="ghost" size="sm" className="gap-2">
                        <ArrowLeft className="h-4 w-4" />
                        Back to Messages
                    </Button>
                </Link>
            </div>
            <Suspense fallback={<SuspenseLoading />}>
                <FormBuilderView
                    forms={forms as any}
                    projects={projects}
                    baseUrl={baseUrl}
                    currentUserId={session.user.id}
                    teamCaptchaConfig={teamCaptchaConfig}
                />
            </Suspense>
        </Container>
    );
};

export default FormsPage;
