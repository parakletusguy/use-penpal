import type { NextConfig } from "next";

const config: NextConfig = {
  serverExternalPackages: ["pdfkit", "fontkit"],
  outputFileTracingIncludes: {
    "/api/projects/*/export": ["./assets/manuscript-fonts/*.ttf"],
    "/api/projects/*/datasets": ["./workers/analysis/runner.R"],
    "/api/projects/*/datasets/*/analysis": [
      "./workers/analysis/runner.py", "./workers/analysis/runner-1.0.0.py",
      "./workers/analysis/requirements.txt", "./workers/analysis/runner.R",
    ],
  },
};

export default config;
