import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { unzipSync } from "fflate";

const accountPath = "/api/account/data-export";
const privacy = "/api/account/privacy";
const remove = "/api/account/deletion";
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

async function archive(client, id) {
  const response = await client.request(id ? accountPath + "?project=" + id : accountPath);
  assert.equal(response.status, 200, "The signed-in researcher can download their data");
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  const files = unzipSync(response.bytes);
  const data = JSON.parse(Buffer.from(files["penpal-data.json"]));
  assert.equal(data.scope, id ? "project" : "account");
  assert.equal(Object.keys(files).length, data.originalFiles.length + 1);
  for (const entry of data.originalFiles) {
    assert.ok(data.projects.some(({ project }) => project.id === entry.projectId));
    assert.ok(entry.path.startsWith("projects/" + entry.projectId + "/files/"));
    assert.equal(files[entry.path].byteLength, entry.sizeBytes);
    assert.equal(sha256(files[entry.path]), entry.sha256);
  }
  return { files, data };
}

async function eventually(read, predicate) {
  const deadline = Date.now() + 12_000;
  do {
    const value = await read();
    if (predicate(value)) return value;
    await delay(150);
  } while (Date.now() < deadline);
  assert.fail("The expected deletion receipt was not available before the deadline");
}

export async function verifyPrivacyLifecycle({
  site, email, other, otherId, secondSession, id, source, evidenceQuote, analysis, datasetCsv, deletion, readCodeEmail,
}) {
  const anonymous = site.newClient();
  const projectPath = accountPath + "?project=" + id;
  const { request } = site;
  const action = { action: "delete-project", projectId: id, operationId: randomUUID(), confirmation: "DELETE" };
  for (const path of [accountPath, projectPath, privacy]) assert.equal((await anonymous.request(path)).status, 401);
  assert.equal((await anonymous.request(privacy, action)).status, 401);
  assert.equal((await other.request(projectPath)).status, 404);
  assert.equal((await other.request(privacy, action)).status, 404);
  assert.equal((await request(privacy, { ...action, confirmation: "" })).status, 400);
  assert.equal((await request(privacy, action, "POST", { "sec-fetch-site": "cross-site" })).status, 403);
  const otherArchive = await archive(other);
  assert.deepEqual(otherArchive.data.projects.map(({ project }) => project.id), [otherId]);

  const { files, data } = await archive(site, id);
  assert.equal(data.account, null);
  assert.deepEqual(data.projects.map(({ project }) => project.id), [id]);
  const [record] = data.projects;
  const exportedSource = record.sources.find((item) => item.id === source.id);
  assert.equal(exportedSource.verification, "verified");
  assert.equal(exportedSource.record.doi, source.doi);
  assert.ok(record.evidencePassages.some((item) => item.body === evidenceQuote));
  assert.ok(record.claimAssessments.some((item) => item.status === "supported"));
  assert.ok(record.analysisRuns.some((run) => run.id === analysis.runId && run.result.metrics.mean === 2));
  assert.ok(record.methodsRevisions.length && record.draftRevisions.length);
  assert.equal(record.profileRevisions.find(row => row.version === 0).profile.institution, "Synthetic College");
  assert.equal(record.profileRevisions.find(row => row.version === 1).profile.targetDate, "2027-03-15");
  const csv = data.originalFiles.find((entry) => entry.id === analysis.datasetId);
  assert.deepEqual(Buffer.from(files[csv.path]), Buffer.from(datasetCsv));
  const feedback = { action: "feedback", operationId: randomUUID(), message: "Disposable privacy test" };
  assert.equal((await request(privacy, feedback)).status, 201);
  const before = (await archive(site)).data;
  assert.equal(before.account.email, email);
  assert.notEqual(before.account.id, otherArchive.data.account.id);
  assert.ok(before.projects.every(({ project }) => project.owner_id === before.account.id));
  const retained = before.projects.filter(({ project }) => project.id !== id);
  assert.ok(retained.length > 0);
  assert.deepEqual(before.projects.find(({ project }) => project.id === id), record);
  assert.deepEqual(before.originalFiles.filter((file) => file.projectId === id), data.originalFiles);
  deletion.ownerId = before.account.id;

  const requested = await request(privacy, action);
  assert.equal(requested.status, 202);
  assert.equal(JSON.parse(requested.html).requestId, action.operationId);
  const readProjects = async (client) => {
    const response = await client.request(privacy);
    assert.equal(response.status, 200);
    return JSON.parse(response.html).receipts;
  };
  await eventually(() => readProjects(site), (items) => items.length === 1 && items[0].completed_at);
  assert.deepEqual(await readProjects(other), []);
  const retry = { action: "retry-deletion", requestId: action.operationId };
  assert.equal((await other.request(privacy, retry)).status, 404);
  assert.equal((await request(privacy, retry)).status, 200);
  assert.equal((await request(projectPath)).status, 404);
  assert.equal((await request(analysis.runPath + "&download=package")).status, 404);
  const after = (await archive(site)).data;
  assert.deepEqual(after.projects, retained);
  assert.ok(after.originalFiles.every((entry) => entry.projectId !== id));
  assert.deepEqual(after.account.privacy.feedback.map(({ message }) => message), [feedback.message]);
  assert.deepEqual(after.account.privacy.projectDeletionRequests.map((item) => item.project_id), [id]);

  const send = { action: "send-code", expectedOwnerId: before.account.id };
  assert.equal((await other.request(remove, send)).status, 409);
  assert.equal((await anonymous.request(remove, send)).status, 401);
  await delay(1100);
  const sent = await request(remove, send);
  assert.equal(sent.status, 200, sent.html);
  const message = await readCodeEmail();
  assert.match(message, /Your PenPal sign-in code/);
  const code = message.match(/>(\d{6})<\/span>/)?.[1];
  assert.ok(code, "The disposable inbox received a fresh confirmation code");
  const receipt = randomBytes(32).toString("hex");
  const confirm = { action: "confirm", code, receipt, confirmation: "DELETE", expectedOwnerId: before.account.id };
  assert.equal((await other.request(remove, confirm)).status, 409);
  assert.equal((await request(remove, { ...confirm, expectedOwnerId: undefined })).status, 400);
  const wrongCode = code === "999999" ? "111111" : "999999";
  assert.equal((await request(remove, { ...confirm, confirmation: "" })).status, 400);
  assert.equal((await request(remove, { ...confirm, code: wrongCode })).status, 400);
  assert.equal((await anonymous.request(remove, { action: "read", receipt })).status, 404);
  assert.equal(deletion.attempts, 0);
  const accepted = await request(remove, confirm);
  assert.equal(accepted.status, 202, accepted.html);
  assert.equal((await request(accountPath)).status, 401);
  const read = async () => {
    const response = await anonymous.request(remove, { action: "read", receipt });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /no-store/);
    const info = JSON.parse(response.html).receipt;
    assert.deepEqual(Object.keys(info).sort(), ["completedAt", "requestedAt", "state"]);
    return info;
  };
  const interrupted = await eventually(read, (info) => info.state === "interrupted");
  assert.equal(interrupted.completedAt, null);
  assert.equal(deletion.attempts, 1);
  assert.equal((await anonymous.request(remove, { action: "retry", receipt: sha256(receipt) })).status, 404);
  assert.equal((await anonymous.request(remove, { action: "retry", receipt })).status, 200);
  const completed = await eventually(read, (info) => info.state === "completed");
  assert.equal(completed.requestedAt, interrupted.requestedAt);
  assert.ok(Date.parse(completed.completedAt) >= Date.parse(completed.requestedAt));
  assert.equal((await secondSession.request(accountPath)).status, 401);
  assert.equal((await anonymous.request(remove, { action: "retry", receipt })).status, 200);
  assert.equal(deletion.attempts, 2);
  const survivor = (await archive(other)).data;
  assert.deepEqual(survivor.projects, otherArchive.data.projects);
  assert.equal(survivor.account.id, otherArchive.data.account.id);
}
