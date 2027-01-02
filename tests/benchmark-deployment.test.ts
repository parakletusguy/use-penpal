import assert from "node:assert/strict";
import test from "node:test";
import { benchmarkId } from "../lib/benchmark-deployment.ts";

test("two academic benchmark addresses have distinct visible deployment IDs", () => {
  for (const id of ["82zu1toh7", "2c85ptcrv"]) {
    assert.equal(benchmarkId(`penpal-academic-benchmark-${id}-example-team.vercel.app`), id);
  }
});

test("public sites, branch aliases and malformed addresses have no benchmark label", () => {
  for (const host of [undefined, "", "localhost", "usepenpal.com", "use-penpal-82zu1toh7-example.vercel.app",
    "penpal-academic-benchmark-git-main-example.vercel.app", "penpal-academic-benchmark.vercel.app",
    "penpal-academic-benchmark-82zu1toh7-example.vercel.app/other",
    "penpal-academic-benchmark-82zu1toh7-example.vercel.app.invalid"]) assert.equal(benchmarkId(host), null);
});
