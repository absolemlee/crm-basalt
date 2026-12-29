
export async function register() {
    if (process.env.NEXT_RUNTIME === 'nodejs') {
        // Lead generation is not auto-resumed without a verified, current tenant-bound execution intent.

        // ── Start built-in cron scheduler ────────────────────────────────
        try {
            const { startCronScheduler } = await import('@/lib/cron-scheduler');
            startCronScheduler();
        } catch (cronErr) {
            console.warn('[INSTRUMENTATION] Failed to start cron scheduler:', cronErr);
        }
    }
}
