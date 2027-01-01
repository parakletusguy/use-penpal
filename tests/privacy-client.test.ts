import assert from "node:assert/strict";
import test from "node:test";
import { expireExport, mergeReceipts, privacyScope, readReceipts, requestDeletion, submitAction } from "../lib/privacy-client.ts";

const id = "2e1a73a8-eb93-47f1-81f9-ff7ca376ef19";
const other = "600fbdbd-a840-4b2c-9bc7-c7e20db2f107";
const project = { id: "f92adb75-eff8-44ab-b848-838a4c7296ae", created_at: "2026-12-19T19:00:00.123456+00:00" };
const receipt = { id, project_id: project.id, project_created_at: project.created_at,
  requested_at: "2026-12-20T20:37:00Z", completed_at: null, last_failed_at: null };
const interrupted = () => new Response('{"status":', { status: 202 });
const saved = (requestId = id) => Response.json({ status: "requested", requestId }, { status: 202 });

test("project deletion recovers a lost confirmation from the exact receipt without replaying a POST", async () => {
  for (const [posted, expectedId] of [[interrupted,id], [() => { throw new TypeError("offline"); },id], [() => saved(other),other]] as const) {
    const calls: string[] = [];
    const expected = { ...receipt, id: expectedId };
    const found = await requestDeletion(project, id, async (_, init) => {
      calls.push(init?.method ?? "GET");
      if (init?.method === "POST") {
        assert.deepEqual(JSON.parse(String(init.body)), { action:"delete-project", operationId:id, projectId:project.id, confirmation:"DELETE" });
        return posted();
      }
      assert.equal(init?.cache, "no-store");
      return Response.json({ receipts:[expected] });
    });
    assert.deepEqual(found, [expected]);
    assert.deepEqual(calls, ["POST","GET"]);
  }
});

test("ambiguous deletion cannot borrow a different request, project or creation time", async () => {
  for (const row of [{...receipt,id:other}, {...receipt,project_id:other}, {...receipt,project_created_at:receipt.requested_at}]) {
    await assert.rejects(requestDeletion(project,id,async (_,init) => init?.method === "POST" ?
      interrupted() : Response.json({receipts:[row]})), /confirm this request/);
  }
  await assert.rejects(requestDeletion(project,id,async () => new Response("Sign in")), /confirm this request/);
  const result = await requestDeletion(project,id,async (_,init) => init?.method === "POST" ? saved() : new Response("", {status:503}));
  assert.equal(result,null);
});

test("a broken receipt list never becomes an empty list", async () => {
  for (const payload of [{}, { receipts:null }, { receipts:[{...receipt,requested_at:"bad"}] }, { receipts:[{...receipt,project_id:null}] }]) {
    await assert.rejects(readReceipts(undefined,async () => Response.json(payload)),/unavailable/);
  }
  assert.deepEqual(await readReceipts(undefined,async () => Response.json({receipts:[]})),[]);
});

test("a stalled deletion gets one independent read-only recovery attempt", async t => {
  const post = new AbortController();
  const read = new AbortController();
  const windows = [post, read];
  const limits: number[] = [];
  t.mock.method(AbortSignal, "timeout", (delay: number) => {
    limits.push(delay);
    return windows.shift()!.signal;
  });
  const calls: string[] = [];
  const recovered = await requestDeletion(project, id, async (_, init) => {
    calls.push(init?.method ?? "GET");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    if (init?.method !== "POST") {
      assert.equal(init?.signal, read.signal);
      init?.signal?.throwIfAborted();
      return Response.json({ receipts: [receipt] });
    }
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"status":'));
        init.signal?.addEventListener("abort", () => controller.error(init.signal?.reason), { once: true });
        setImmediate(() => post.abort(new DOMException("Expired", "TimeoutError")));
      },
    }), { status: 202 });
  });
  assert.ok(post.signal.aborted);
  assert.deepEqual(calls, ["POST", "GET"]);
  assert.deepEqual(recovered, [receipt]);
  assert.equal(limits.length, 2);
  assert.ok(limits.every(delay => delay > 0 && delay <= 60_000));
});

test("receipt timeouts preserve uncertain deletions and cancelled polls cannot publish late results", async t => {
  const timeout = AbortSignal.abort(new DOMException("Expired", "TimeoutError"));
  const windows = [new AbortController().signal, timeout, timeout, timeout, new AbortController().signal];
  t.mock.method(AbortSignal, "timeout", () => windows.shift()!);
  const send: typeof fetch = async (_, init) => init?.method === "POST" ? saved() : Response.json({ receipts: [] });
  assert.equal(await requestDeletion(project, id, send), null);
  await assert.rejects(readReceipts(undefined, send), /unavailable/);
  await assert.rejects(submitAction({ action:"retry-deletion",requestId:id },
    async () => Response.json({ status:"completed" })), /Refresh/);
  const polling = new AbortController();
  await assert.rejects(readReceipts(polling.signal, async () => {
    polling.abort();
    return Response.json({ receipts: [receipt] });
  }), { name:"AbortError" });
});

test("feedback and retry each require a readable confirmation for the right action", async () => {
  const feedback = {action:"feedback",operationId:id,message:"Synthetic"} as const;
  const retry = {action:"retry-deletion",requestId:id} as const;
  const received = async () => Response.json({status:"received"},{status:201});
  const completed = async () => Response.json({status:"completed"});
  await submitAction(feedback, received);
  await submitAction(retry, completed);
  await assert.rejects(submitAction(feedback, completed),/confirm/);
  await assert.rejects(submitAction(retry, received),/confirm/);
  await assert.rejects(submitAction(feedback,async () => new Response("{",{status:201})),/confirm/);
  await assert.rejects(submitAction(retry,async () => Response.json({status:"completed"},{status:503})),/confirm/);
});

test("deletion hides only the matching project version while the receipt is being confirmed or retried", () => {
  const sibling = { ...project, id: other };
  const replacement = { ...project, created_at: receipt.requested_at };
  const projects = [project, sibling, replacement];
  for (const scope of [
    privacyScope(projects, [], [project]),
    privacyScope(projects, null, [project]),
    privacyScope(projects, [receipt], []),
    privacyScope(projects, [{ ...receipt, last_failed_at: receipt.requested_at }], []),
  ]) {
    assert.deepEqual(scope.available, [sibling, replacement]);
    assert.ok(scope.accountBlocked);
  }
  const done = privacyScope(projects, [{ ...receipt, completed_at: receipt.requested_at }], []);
  assert.deepEqual(done.available, [sibling, replacement]);
  assert.equal(done.accountBlocked, false);
  assert.notEqual(done.accountRevision, privacyScope(projects, [], []).accountRevision);
});

test("a deletion aborts account and affected project ZIPs but preserves an unrelated project export", async () => {
  const sibling = { ...project, id: other };
  const scope = privacyScope([project, sibling], [], [project]);
  for (const target of [null, project, sibling]) {
    const controller = new AbortController();
    let revoked = 0;
    controller.signal.addEventListener("abort", () => revoked++, { once: true });
    const late = Promise.resolve().then(() => controller.signal.aborted ? "discarded" : "ready");
    const current = scope.available?.find(item => item.id === target?.id);
    const operation = { controller, project: target, revision: "" };
    assert.equal(expireExport(operation, current, scope.accountBlocked, scope.accountRevision), target !== sibling);
    assert.equal(revoked, target === sibling ? 0 : 1);
    assert.equal(await late, target === sibling ? "ready" : "discarded");
  }
});

test("a newly discovered completed receipt expires an old account ZIP and reused IDs never inherit a project ZIP", () => {
  const controller = new AbortController();
  const account = { controller, project: null, revision: "" };
  assert.equal(expireExport(account, project, false, ""), false);
  assert.ok(expireExport(account, project, false, receipt.id));
  assert.ok(controller.signal.aborted);
  const single = { controller: new AbortController(), project, revision: "" };
  assert.ok(expireExport(single, { ...project, created_at: receipt.requested_at }, false, receipt.id));
  assert.ok(single.controller.signal.aborted);
});

test("an interrupted receipt refresh keeps earlier deletions hidden and unrelated projects available", () => {
  const second = { ...project, id: other };
  const third = { ...project, id };
  const completed = { ...receipt, completed_at: receipt.requested_at };
  for (const latest of [null, [], [receipt]]) {
    const confirmed = mergeReceipts([completed], latest);
    assert.deepEqual(confirmed, [completed]);
    const scope = privacyScope([project, second, third], confirmed, [second]);
    assert.deepEqual(scope.available, [third]);
    assert.deepEqual(scope.unresolved, [second]);
    assert.ok(scope.accountBlocked);
  }
  assert.ok(privacyScope([project], null, []).accountBlocked);
});

test("each uncertain deletion needs its own project and creation time before account exports resume", () => {
  const second = { ...project, id: other };
  const submitted = [project, second];
  const old = { ...receipt, id: other, project_created_at: receipt.requested_at, completed_at: receipt.requested_at };
  const done = { ...receipt, completed_at: receipt.requested_at };
  const partial = mergeReceipts([old], [{ ...done, project_id: other }]);
  const waiting = privacyScope(submitted, partial, submitted);
  assert.deepEqual(waiting.unresolved, [project]);
  assert.deepEqual(waiting.available, []);
  assert.ok(waiting.accountBlocked);
  const confirmed = mergeReceipts(partial, [{ ...done, id: project.id }]);
  const resolved = privacyScope(submitted, confirmed, submitted);
  assert.deepEqual(resolved.unresolved, []);
  assert.deepEqual(resolved.available, []);
  assert.equal(resolved.accountBlocked, false);
});
