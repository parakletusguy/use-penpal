import assert from "node:assert/strict";
import test from "node:test";
import { readReceipts, requestDeletion, submitAction } from "../lib/privacy-client.ts";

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
