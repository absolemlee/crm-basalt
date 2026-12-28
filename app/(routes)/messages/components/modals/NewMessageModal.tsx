"use client";

import React, { useState } from "react";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
    DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import fetcher from "@/lib/fetcher";
import { Sparkles, Wand2, MousePointerClick, Eye, ShieldCheck } from "lucide-react";

interface NewMessageModalProps {
    customTrigger?: React.ReactNode;
}

export const NewMessageModal = ({ customTrigger }: NewMessageModalProps) => {
    const [open, setOpen] = useState(false);
    const [isSending, setIsSending] = useState(false);
    const [toUserId, setToUserId] = useState("");
    const [subject, setSubject] = useState("");
    const [body, setBody] = useState("");
    const [sendEmail, setSendEmail] = useState(false);
    const [trackClicks, setTrackClicks] = useState(false);
    const [trackOpens, setTrackOpens] = useState(false);
    const [isEnhancing, setIsEnhancing] = useState(false);
    const router = useRouter();

    const { data: teamData } = useSWR(open ? "/api/team/members" : null, fetcher);
    const teamMembers = teamData?.members || [];

    const handleSendMessage = async () => {
        if (!toUserId || !body.trim()) {
            toast.error("Please select a recipient and enter a message");
            return;
        }

        setIsSending(true);
        try {
            const res = await fetch(sendEmail ? "/api/email/send" : "/api/messages", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(sendEmail ? {to:toUserId,subject,text:body} : {recipient_ids:[toUserId],subject,body_text:body,status:"SENT"}),
            });
            if (!res.ok) {
                const data=await res.json().catch(()=>({}));
                throw new Error(data.message || "Failed to send message");
            }

            toast.success("Message sent successfully!");
            setOpen(false);
            setToUserId("");
            setSubject("");
            setBody("");
            setSendEmail(false);
            router.refresh();
        } catch (error) {
            toast.error(error instanceof Error ? error.message : "Failed to send message");
        } finally {
            setIsSending(false);
        }
    };

    const handleEnhance = async () => {
        if (!body.trim()) {
            toast.error("Please enter some text to enhance");
            return;
        }

        setIsEnhancing(true);
        try {
            const res = await fetch("/api/ai/enhance-email", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    subject,
                    message: body,
                    instruction: "Make this message more professional and clear."
                }),
            });

            if (!res.ok) throw new Error("Failed to enhance message");

            // Handle stream
            const reader = res.body?.getReader();
            const decoder = new TextDecoder();
            if (!reader) return;

            let newBody = "";
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                newBody += decoder.decode(value, { stream: true });
                setBody(newBody); // Real-time update
            }
            toast.success("Message enhanced!");
        } catch (error) {
            toast.error("Failed to enhance message");
        } finally {
            setIsEnhancing(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                {customTrigger || <Button size="sm">New Message</Button>}
            </DialogTrigger>
            <DialogContent className="sm:max-w-[500px] bg-black/90 border-white/10 backdrop-blur-2xl transition-colors duration-300">
                <DialogHeader>
                    <div className="flex flex-col gap-1">
                        <div className="flex items-center justify-between">
                            <DialogTitle className="text-xl md:text-2xl font-black bg-gradient-to-r from-primary to-primary/50 bg-clip-text text-transparent italic tracking-tight uppercase leading-relaxed py-2 px-2">
                                {sendEmail ? "Send Email" : "New Internal Message"}
                            </DialogTitle>
                        </div>
                        <DialogDescription className="text-white/60">
                            {sendEmail ? "Send an email to details below." : "Send a message to another team member."}
                        </DialogDescription>
                    </div>
                </DialogHeader>

                <div className="space-y-4 py-4">
                    {/* Switch at the top */}
                    <div className="flex items-center space-x-2 pb-2">
                        <Switch
                            id="send-email"
                            checked={sendEmail}
                            onCheckedChange={(checked) => {
                                setSendEmail(checked);
                                setToUserId(""); // Clear when switching modes to avoid ID/Email mismatch
                            }}
                            className="data-[state=checked]:bg-primary"
                        />
                        <Label htmlFor="send-email" className="text-white/80 cursor-pointer">
                            Send as Email
                        </Label>
                    </div>

                    {sendEmail && (
                        <div className="grid grid-cols-2 gap-3 bg-white/[0.03] rounded-xl p-3 border border-white/5 animate-in fade-in slide-in-from-top-2 duration-300">
                            <div className="flex items-center justify-between p-2 rounded-lg bg-white/[0.02] border border-white/5">
                                <div className="flex items-center gap-2">
                                    <div className="h-7 w-7 rounded-md bg-orange-500/10 flex items-center justify-center border border-orange-500/20">
                                        <MousePointerClick className="h-3.5 w-3.5 text-orange-400" />
                                    </div>
                                    <div className="flex flex-col">
                                        <span className="text-[10px] font-bold text-white/70 uppercase">CTR</span>
                                    </div>
                                </div>
                                <Switch disabled checked={trackClicks} onCheckedChange={setTrackClicks} className="scale-75" />
                            </div>

                            <div className="flex items-center justify-between p-2 rounded-lg bg-white/[0.02] border border-white/5">
                                <div className="flex items-center gap-2">
                                    <div className="h-7 w-7 rounded-md bg-blue-500/10 flex items-center justify-center border border-blue-500/20">
                                        <Eye className="h-3.5 w-3.5 text-blue-400" />
                                    </div>
                                    <div className="flex flex-col">
                                        <span className="text-[10px] font-bold text-white/70 uppercase">Open</span>
                                    </div>
                                </div>
                                <Switch disabled checked={trackOpens} onCheckedChange={setTrackOpens} className="scale-75" />
                            </div>
                        </div>
                    )}

                    <div className="space-y-2">
                        <Label htmlFor="to" className="text-white/80">To</Label>
                        {sendEmail ? (
                            <Input
                                placeholder="Recipient email address"
                                value={toUserId}
                                onChange={(e) => setToUserId(e.target.value)}
                                className="bg-white/5 border-white/10 text-white placeholder:text-white/20"
                            />
                        ) : (
                            <Select value={toUserId} onValueChange={setToUserId}>
                                <SelectTrigger className="bg-white/5 border-white/10 text-white">
                                    <SelectValue placeholder="Select team member" />
                                </SelectTrigger>
                                <SelectContent className="bg-neutral-900 border-white/10 text-white">
                                    {teamMembers.map((member: any) => (
                                        <SelectItem key={member.id} value={member.id}>
                                            {member.name || member.email}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        )}
                    </div>

                    <div className="space-y-2">
                        <Label htmlFor="subject" className="text-white/80">Subject</Label>
                        <Input
                            id="subject"
                            placeholder="Message subject"
                            value={subject}
                            onChange={(e) => setSubject(e.target.value)}
                            className="bg-white/5 border-white/10 text-white placeholder:text-white/20"
                        />
                    </div>

                    <div className="space-y-2 relative">
                        <div className="flex items-center justify-between">
                            <Label htmlFor="body" className="text-white/80">Message</Label>
                            <Button
                                size="sm"
                                variant="ghost"
                                onClick={handleEnhance}
                                disabled={isEnhancing || !body.trim()}
                                className="h-6 px-2 text-[10px] text-purple-400 hover:text-purple-300 hover:bg-purple-400/10"
                            >
                                <Sparkles className="w-3 h-3 mr-1.5" />
                                {isEnhancing ? "Enhancing..." : "AI Enhance"}
                            </Button>
                        </div>
                        <div className="relative">
                            <Textarea
                                id="body"
                                placeholder="Write your message..."
                                rows={6}
                                value={body}
                                onChange={(e) => setBody(e.target.value)}
                                className="bg-white/5 border-white/10 text-white placeholder:text-white/20 resize-none pr-2"
                            />
                        </div>
                    </div>
                </div>

                <DialogFooter>
                    <Button variant="outline" onClick={() => setOpen(false)} className="border-white/10 text-white hover:bg-white/5">
                        Cancel
                    </Button>
                    <Button onClick={handleSendMessage} disabled={isSending} className="bg-primary text-white hover:bg-primary/90">
                        {isSending ? "Sending..." : (sendEmail ? "Send Email" : "Send Message")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};
