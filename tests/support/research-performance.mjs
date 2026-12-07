import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

const concurrentUsers = 25;
const readRounds = 5;
export const fixtureProviderDelayMs = 120;

function percentile95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(0.95 * sorted.length) - 1]);
}

async function measureRead({ client, projectId }) {
  const start = performance.now();
  const result = await client.request(`/api/projects/${projectId}/discovery`);
  const elapsed = performance.now() - start;
  assert.equal(result.status, 200, result.html);
  assert.equal(JSON.parse(result.html).job, null, "A new project has no prior discovery job");
  return elapsed;
}

async function measureDiscovery({ client, projectId }) {
  const id = randomUUID();
  const start = performance.now();
  const started = await client.request(`/api/projects/${projectId}/discovery`, { id, search: {
    action: "search", query: "household flood protection", year: "all", access: "all", publication: "all",
    includeCrossref: false,
  } });
  const firstStatusMs = performance.now() - start;
  assert.equal(started.status, 202, started.html);
  let job = JSON.parse(started.html).job;
  assert.equal(job.id, id);
  assert.ok(["queued", "running"].includes(job.status));

  while (["queued", "running"].includes(job.status) && performance.now() - start < 45_000) {
    await delay(150);
    const result = await client.request(`/api/jobs/${id}`);
    assert.equal(result.status, 200, result.html);
    job = JSON.parse(result.html).job;
  }
  assert.equal(job.status, "succeeded", `Discovery failed for ${id}: ${job.errorCode ?? job.status}`);
  assert.equal(job.results.length, 1);
  return { firstStatusMs, completionMs: performance.now() - start };
}

export async function measureResearchPerformance(t, setupAccount) {
  const accounts = [];
  for (let offset = 0; offset < concurrentUsers; offset += 5) {
    const batch = await Promise.all(Array.from({ length: 5 }, (_, index) => setupAccount(offset + index + 1)));
    accounts.push(...batch);
  }

  const reads = [];
  for (let round = 0; round < readRounds; round++) {
    reads.push(...await Promise.all(accounts.map(measureRead)));
  }
  const jobs = await Promise.all(accounts.map(measureDiscovery));
  const report = {
    environment: `${process.platform} ${process.version}, ${availableParallelism()} logical CPUs, Postgres 17 and PostgREST`,
    users: concurrentUsers, reads: reads.length, searchJobs: jobs.length, failures: 0,
    ordinaryReadP95Ms: percentile95(reads), firstStatusP95Ms: percentile95(jobs.map(({ firstStatusMs }) => firstStatusMs)),
    firstStatusMaxMs: Math.ceil(Math.max(...jobs.map(({ firstStatusMs }) => firstStatusMs))),
    searchCompletionP95Ms: percentile95(jobs.map(({ completionMs }) => completionMs)),
    provider: `OpenAlex fixture with ${fixtureProviderDelayMs} ms response`,
  };
  t.diagnostic("NFR-02 " + JSON.stringify(report));
  if (process.env.GITHUB_STEP_SUMMARY) {
    const summary = Object.entries(report).map(([key, value]) => `| ${key} | ${value} |`).join("\n");
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `\n### NFR-02 · Discovery performance in CI\n\n| Metric | Result |\n| --- | --- |\n${summary}\n`);
  }
}
