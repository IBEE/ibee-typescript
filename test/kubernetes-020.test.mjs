// Contract 0.18.1 to 0.20.0: Kubernetes access, kubeconfigs, registries, HA upgrade and
// Optimize, the delete choices and the kubeconfig body.
import assert from "node:assert/strict";
import { test } from "node:test";
import { stubClient } from "./helpers.mjs";

const C = "019abcd0-1234-7000-8000-000000000001";
const R = "6a1f0c3e-2b7d-4e59-8f10-3c4d5e6f7a8b";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OPERATION = {
    id: "op1", kind: "enable_optimize", state: "pending", cluster_id: C,
    created_at: "2026-12-08T09:00:00Z", updated_at: "2026-12-08T09:00:00Z",
};
const CLUSTER = {
    id: C, name: "web", state: "running", tier: "ha", upgraded_from_standard: true,
    optimize: { enabled: true, changed_at: "2026-12-08T09:00:00Z" },
};
const ACCEPTED = { operation: OPERATION, cluster: CLUSTER };
const GRANT = {
    id: "g1", name: "laptop", user_id: "1042", role: "read", created_at: "2026-12-08T09:00:00Z",
    expires_at: "2026-12-15T09:00:00Z", revoked_at: null, revoke_reason: null, status: "active", removing: false,
};
const ACCESS = {
    owner_user_id: "1001", mode: "members", members: [{ user_id: "1042", role: "read" }],
    caller: { user_id: "1001", can_manage: true, max_role: "admin" }, revoked: 0,
};

test("kubernetes 0.20.0: the twelve new calls keep the public paths, bodies and the workspace", async () => {
    const answers = [
        { json: ACCESS },
        { json: { ...ACCESS, revoked: 2 } },
        { json: { items: [GRANT], can_manage: true } },
        { json: { ...GRANT, status: "revoked", removing: true, deletion: { resource_id: "g1", state: "revoked" } } },
        { json: { items: [{ id: "a1", registry_id: R, registry_name: "team", state: "attached" }] } },
        { status: 202, json: ACCEPTED },
        { status: 202, json: { ...ACCEPTED, deletion: { resource_id: R, state: "detaching" } } },
        { status: 202, json: ACCEPTED },
        { status: 202, json: ACCEPTED },
        { status: 202, json: ACCEPTED },
        { json: { cluster_id: C, optimize: { enabled: true }, collection: { state: "collecting", day: 1, days_required: 7 } } },
        { json: { cluster_id: C, namespace: "shop", kind: "Deployment", name: "web", containers: [{ name: "app", points: [] }] } },
    ];
    const { client, calls } = stubClient(() => answers.shift());
    const k8s = client.kubernetes;
    assert.equal((await k8s.getKubernetesClusterAccess({ cluster_id: C })).caller.can_manage, true);
    const changed = await k8s.updateKubernetesClusterAccess({
        cluster_id: C, mode: "members", members: [{ user_id: "1042", role: "read" }],
    });
    assert.equal(changed.revoked, 2);
    assert.deepEqual(calls[1].body, { mode: "members", members: [{ user_id: "1042", role: "read" }] });
    assert.equal((await k8s.listKubernetesKubeconfigs({ cluster_id: C })).items[0].name, "laptop");
    const revoked = await k8s.revokeKubernetesKubeconfig({ cluster_id: C, kubeconfig_id: "g1" });
    assert.deepEqual([revoked.status, revoked.deletion.state], ["revoked", "revoked"]);
    assert.equal((await k8s.listKubernetesClusterRegistries({ cluster_id: C })).items[0].registry_name, "team");
    await k8s.attachKubernetesClusterRegistries({ cluster_id: C, registry_ids: [R] });
    assert.deepEqual(calls[5].body, { registry_ids: [R] });
    assert.equal((await k8s.detachKubernetesClusterRegistry({ cluster_id: C, registry_id: R })).deletion.state, "detaching");
    const upgraded = await k8s.upgradeKubernetesClusterTier({ cluster_id: C, tier: "ha" });
    assert.deepEqual(calls[7].body, { tier: "ha" });
    assert.equal(upgraded.cluster.upgraded_from_standard, true);
    await k8s.enableKubernetesOptimize({ cluster_id: C });
    await k8s.disableKubernetesOptimize({ cluster_id: C });
    assert.equal((await k8s.getKubernetesOptimization({ cluster_id: C })).collection.state, "collecting");
    const usage = await k8s.getKubernetesWorkloadUsage({ cluster_id: C, namespace: "shop", kind: "Deployment", name: "web", days: 3 });
    assert.equal(usage.containers[0].name, "app");
    const base = `/kubernetes/clusters/${C}`;
    assert.deepEqual(calls.map((c) => [c.method, c.path]), [
        ["GET", `${base}/access`], ["PUT", `${base}/access`], ["GET", `${base}/kubeconfigs`],
        ["DELETE", `${base}/kubeconfigs/g1`], ["GET", `${base}/registries`], ["POST", `${base}/registries`],
        ["DELETE", `${base}/registries/${R}`], ["POST", `${base}/tier`], ["POST", `${base}/optimize`],
        ["DELETE", `${base}/optimize`], ["GET", `${base}/optimization`],
        ["GET", `${base}/optimization/workloads/shop/Deployment/web/usage`],
    ]);
    assert.equal(calls[11].url.searchParams.get("days"), "3");
    assert.ok(calls.every((c) => c.url.searchParams.get("workspace_id") === "710995"));
    // Registry attach and detach, the tier upgrade and Optimize on and off carry a key;
    // the access change and the kubeconfig revoke declare none.
    for (const i of [5, 6, 7, 8, 9]) assert.match(calls[i].headers.get("idempotency-key"), UUID, String(i));
    for (const i of [1, 3]) assert.equal(calls[i].headers.get("idempotency-key"), null, String(i));
});

test("kubernetes 0.20.0: keyed writes reuse their Idempotency-Key on retry; the access change is sent once", async () => {
    const flaky = (call, n) => (n === 1 ? { status: 503, json: { error: "unavailable" } } : { status: 202, json: ACCEPTED });
    for (const call of [
        (k) => k.attachKubernetesClusterRegistries({ cluster_id: C, registry_id: R }),
        (k) => k.detachKubernetesClusterRegistry({ cluster_id: C, registry_id: R }),
        (k) => k.upgradeKubernetesClusterTier({ cluster_id: C, tier: "ha" }),
        (k) => k.enableKubernetesOptimize({ cluster_id: C }),
        (k) => k.disableKubernetesOptimize({ cluster_id: C }),
    ]) {
        const { client, calls } = stubClient(flaky);
        await call(client.kubernetes);
        assert.equal(calls.length, 2);
        assert.equal(calls[0].headers.get("idempotency-key"), calls[1].headers.get("idempotency-key"));
    }
    const { client, calls } = stubClient(flaky);
    await assert.rejects(client.kubernetes.updateKubernetesClusterAccess({ cluster_id: C, mode: "owner" }));
    assert.equal(calls.length, 1);
});

test("kubernetes delete choices and kubeconfig options are sent as given", async () => {
    const answers = [
        { status: 202, json: { ...ACCEPTED, deletion: { resource_id: C, state: "deleting" } } },
        { status: 202, json: { ...ACCEPTED, deletion: { resource_id: C, state: "deleting" } } },
        { json: { ...GRANT, filename: "web-laptop.kubeconfig", kubeconfig: "apiVersion: v1\n" } },
    ];
    const { client, calls } = stubClient(() => answers.shift());
    const k8s = client.kubernetes;
    const choices = { load_balancers: ["lb-1"], volumes: ["vol-1"], vpc: true, nat_gateway: true };
    await k8s.deleteKubernetesCluster({ cluster_id: C, delete: choices });
    assert.deepEqual(calls[0].body, { delete: choices });
    await k8s.deleteKubernetesCluster({ cluster_id: C, delete: { all: true } });
    assert.deepEqual(calls[1].body, { delete: { all: true } });
    const issued = await k8s.getKubernetesKubeconfig({ cluster_id: C, name: "laptop", role: "read", expires_in_days: 7 });
    assert.deepEqual(calls[2].body, { name: "laptop", role: "read", expires_in_days: 7 });
    assert.deepEqual([issued.role, issued.status, issued.filename], ["read", "active", "web-laptop.kubeconfig"]);
});
