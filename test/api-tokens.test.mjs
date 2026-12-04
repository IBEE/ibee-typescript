// Contract 0.18.0: API tokens, as client.apiTokens.list/create/get/delete/listScopes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { stubClient } from "./helpers.mjs";

const TOKEN = {
    id: "cred_1", name: "ci-deploy", description: "GitHub Actions deploys", scopes: ["vm.read", "vm.write"],
    workspace_scope: "selected", workspace_ids: ["907479"], status: "active",
    token_prefix: "ibee_prod_key_ab12", expires_at: "2027-06-30T00:00:00Z", last_used_at: null,
    created_at: "2026-12-02T10:00:00Z",
};

test("api tokens: the five calls keep the public paths and the workspace", async () => {
    const answers = [
        { status: 200, json: { items: [{ scope: "vm.read", description: "View Cloud and GPU VMs." }] } },
        { status: 201, json: { ...TOKEN, token: "ibee_prod_key_secret" } },
        { status: 200, json: { items: [TOKEN], total: 1 } },
        { status: 200, json: TOKEN },
        { status: 200, json: { id: "cred_1", status: "revoked", revoked_at: "2026-12-02T11:00:00Z" } },
    ];
    const { client, calls } = stubClient(() => answers.shift());
    const scopes = await client.apiTokens.listScopes();
    assert.equal(scopes.items[0].scope, "vm.read");
    const body = {
        name: "ci-deploy", description: "GitHub Actions deploys", scopes: ["vm.read", "vm.write"],
        workspace_ids: ["907479"], expires_at: "2027-06-30T00:00:00Z",
    };
    const created = await client.apiTokens.create(body);
    assert.equal(created.token, "ibee_prod_key_secret");
    assert.deepEqual(calls[1].body, body);
    const listed = await client.apiTokens.list();
    assert.deepEqual([listed.total, listed.items[0].status], [1, "active"]);
    assert.equal((await client.apiTokens.get({ token_id: "cred_1" })).name, "ci-deploy");
    assert.equal((await client.apiTokens.delete({ token_id: "cred_1" })).status, "revoked");
    assert.deepEqual(calls.map((c) => [c.method, c.path]), [
        ["GET", "/api-token-scopes"], ["POST", "/api-tokens"], ["GET", "/api-tokens"],
        ["GET", "/api-tokens/cred_1"], ["DELETE", "/api-tokens/cred_1"],
    ]);
    assert.ok(calls.every((c) => c.url.searchParams.get("workspace_id") === "710995"));
});

test("api token create is sent once", async () => {
    const { client, calls } = stubClient(() => ({ status: 503, json: { detail: "busy" } }));
    await assert.rejects(client.apiTokens.create({ name: "a", scopes: ["vm.read"] }));
    assert.equal(calls.length, 1);
});
