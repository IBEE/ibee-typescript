import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { Ibee, IbeeError, IbeeTimeoutError } from "../dist/index.js";

function client(fetch) {
    return new Ibee({ token: "test", workspaceId: "1", baseUrl: "https://mock.invalid", timeoutInSeconds: 1, fetch });
}

// Count timers keeping this test process alive without racing a wall-clock deadline.
function timers() {
    return process.getActiveResourcesInfo().filter((type) => type === "Timeout").length;
}

test("dropped requests release their deadlines and a shared caller signal", async () => {
    const caller = new AbortController();
    const unrelated = () => {};
    caller.signal.addEventListener("abort", unrelated);
    const sdk = client(async () => {
        await setImmediate();
        throw new TypeError("connection reset");
    });
    const before = timers();
    for (let i = 0; i < 5; i++) {
        await assert.rejects(sdk.cloudVms.listCloudVms({}, { abortSignal: caller.signal }), {
            name: "IbeeError",
            message: /connection reset/,
        });
    }
    assert.equal(timers(), before);
    assert.deepEqual(getEventListeners(caller.signal, "abort"), [unrelated]);
    assert.equal(caller.signal.aborted, false);
});

test("a synchronous fetch error releases the deadline and propagates unchanged through client.fetch", async () => {
    const error = new TypeError("offline");
    const sdk = client(() => {
        throw error;
    });
    const before = timers();
    await assert.rejects(sdk.fetch("/compute/cloud-vms"), (err) => err === error);
    assert.equal(timers(), before);
});

function waitForAbort(_, { signal }) {
    return new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    });
}

test("the deadline still aborts a pending request", async () => {
    const sdk = client(waitForAbort);
    await assert.rejects(sdk.cloudVms.listCloudVms({}, { timeoutInSeconds: 0.01 }), IbeeTimeoutError);
});

test("caller cancellation releases the deadline and stays distinct from a timeout", async () => {
    const caller = new AbortController();
    const sdk = client((url, init) => {
        queueMicrotask(() => caller.abort());
        return waitForAbort(url, init);
    });
    const before = timers();
    await assert.rejects(
        sdk.cloudVms.listCloudVms({}, { abortSignal: caller.signal }),
        (err) => err instanceof IbeeError && /user aborted/i.test(err.message),
    );
    assert.equal(timers(), before);
});

test("headers clear the deadline while the caller can still abort a streaming body", async () => {
    const caller = new AbortController();
    const sdk = client(async (_, { signal }) => new Response(new ReadableStream({
        start(controller) {
            signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
        },
    })));
    const before = timers();
    const response = await sdk.fetch("/compute/cloud-vms", { signal: caller.signal });
    assert.equal(timers(), before);
    const body = response.body.getReader().read();
    caller.abort();
    await assert.rejects(body, (err) => err === caller.signal.reason);
});
