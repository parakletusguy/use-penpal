import type { NextConfig } from "next";

const config: NextConfig = {
  serverExternalPackages: ["pdfkit", "fontkit"],
  outputFileTracingIncludes: {
    "/api/projects/*/export": ["./assets/manuscript-fonts/*.ttf"],
    "/api/projects/*/datasets/*/analysis": ["./workers/analysis/runner.py", "./workers/analysis/requirements.txt"],
  },
};

export default config;
