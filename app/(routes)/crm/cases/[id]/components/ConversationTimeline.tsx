"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

type Item = { id: string; channel: string; direction: string; source_kind: string; occurred_at: string };
type Page = { case_id: string; items: Item[]; next_cursor: string | null };
function isPage(value: unknown, caseId: string): value is Page {
    if (!value || typeof value !== "object") return false;
    const p = value as Partial<Page>;
    return p.case_id === caseId && (p.next_cursor === null || typeof p.next_cursor === "string") &&
        Array.isArray(p.items) && p.items.every(i => i && typeof i.id === "string" &&
            typeof i.channel === "string" && typeof i.direction === "string" &&
            typeof i.source_kind === "string" && typeof i.occurred_at === "string" &&
            Number.isFinite(Date.parse(i.occurred_at)));
}
export default function ConversationTimeline({ caseId }: { caseId: string }) {
    const [request, setRequest] = useState<{ cursor: string | null; revision: number }>({cursor: null, revision: 0});
    const [page, setPage] = useState<Page | null>(null);
    const [status, setStatus] = useState<"loading" | "ready" | "unavailable">("loading");
    useEffect(() => {
        const controller = new AbortController();
        setPage(null);
        setStatus("loading");
        const params = new URLSearchParams({ limit: "20" });
        if (request.cursor) params.set("cursor", request.cursor);
        fetch(`/api/uoc/conversations/${encodeURIComponent(caseId)}?${params}`, {
            cache: "no-store", credentials: "same-origin", signal: controller.signal,
            headers: { Accept: "application/json" },
        }).then(async r => {
            if (!r.ok) throw new Error("Unavailable");
            const data: unknown = await r.json();
            if (!isPage(data, caseId)) throw new Error("Invalid response");
            if (!controller.signal.aborted) { setPage(data); setStatus("ready"); }
        }).catch(() => {
            if (!controller.signal.aborted) { setPage(null); setStatus("unavailable"); }
        });
        return () => controller.abort();
    }, [caseId, request]);

    // Clear existing metadata immediately before requesting another authorized page.
    function navigate(cursor: string | null) {
        setPage(null);
        setStatus("loading");
        setRequest(prev => ({ cursor, revision: prev.revision + 1 }));
    }
    return (
        <section aria-label="Conversation activity" className="mt-6 rounded-lg border bg-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-semibold">Conversation activity</h2>
                <Button variant="outline" size="sm" onClick={() => navigate(null)} disabled={status === "loading"}>Refresh</Button>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">Authorized interaction metadata only.</p>
            <div className="mt-4" aria-live="polite" aria-busy={status === "loading"}>
                {status === "loading" && <p className="text-sm">Loading activity…</p>}
                {status === "unavailable" && <p className="text-sm text-muted-foreground">Activity unavailable.</p>}
                {status === "ready" && page && (
                    <>
                        {page.items.length === 0 ? <p className="text-sm text-muted-foreground">No visible interactions on this page.</p> :
                            <ol className="divide-y">
                                {page.items.map(item => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                                    <div>
                                        <p className="text-sm font-medium">{item.channel} · {item.direction}</p>
                                        <p className="text-xs text-muted-foreground">{item.source_kind === "MAMEYAL_RECEPTION" ? "Mameyal reception" : item.source_kind}</p>
                                    </div>
                                    <time className="text-xs text-muted-foreground" dateTime={item.occurred_at}>{new Date(item.occurred_at).toLocaleString()}</time>
                                </li>)}
                            </ol>}
                        {page.next_cursor && <Button className="mt-3" size="sm" variant="outline" onClick={() => navigate(page.next_cursor)}>Older activity</Button>}
                    </>
                )}
            </div>
        </section>
    );
}
