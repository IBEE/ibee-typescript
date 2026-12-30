const TIMEOUT = "timeout";

export function getTimeoutSignal(timeoutMs: number): { signal: AbortSignal; abortId: ReturnType<typeof setTimeout> } {
    const controller = new AbortController();
    const abortId = setTimeout(() => controller.abort(TIMEOUT), timeoutMs);
    return { signal: controller.signal, abortId };
}

export function anySignal(...args: AbortSignal[] | [AbortSignal[]]): { signal: AbortSignal; dispose: () => void } {
    const signals = (args.length === 1 && Array.isArray(args[0]) ? args[0] : args) as AbortSignal[];

    const controller = new AbortController();
    function onAbort(this: AbortSignal) {
        controller.abort(this.reason);
    }

    for (const signal of signals) {
        if (signal.aborted) {
            controller.abort(signal.reason);
            break;
        }

        signal.addEventListener("abort", onAbort, { signal: controller.signal });
    }

    return {
        signal: controller.signal,
        dispose() {
            for (const signal of signals) {
                signal.removeEventListener("abort", onAbort);
            }
        },
    };
}
