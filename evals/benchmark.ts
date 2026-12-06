import { readFile } from "node:fs/promises";
import { scoreRelease } from "./score.ts";
import { tasks } from "./task-matrix.ts";

const [command, file, ...extra] = process.argv.slice(2);
try {
  if (command === "matrix" && !file) {
    console.log(JSON.stringify({ schemaVersion: 1, tasks }, null, 2));
  } else if (command === "score" && file && extra.length === 0) {
    const result = scoreRelease(JSON.parse(await readFile(file, "utf8")));
    console.log(JSON.stringify(result, null, 2));
    if (result.reviewStatus !== "passed") process.exitCode = 1;
  } else {
    console.error("Usage: node --experimental-strip-types evals/benchmark.ts matrix | score <reviews.json>");
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Benchmark input could not be read.");
  process.exitCode = 2;
}
