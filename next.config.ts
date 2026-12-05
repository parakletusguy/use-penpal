import type { NextConfig } from "next";

const config: NextConfig = {
  outputFileTracingIncludes: {
    "/api/projects/*/datasets/*/analysis": ["./workers/analysis/runner.py", "./workers/analysis/requirements.txt"],
  },
};

export default config;
