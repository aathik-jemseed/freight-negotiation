import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Mastra pulls in native addons (DuckDB / libSQL `.node` bindings) that the
  // bundler can't (and shouldn't) inline — it tries to statically resolve every
  // platform branch of their `require()`s and fails. Keep them as runtime
  // `require()`s in the Node.js route handlers that use them (e.g. the Resend
  // webhook, which imports the full `mastra` instance).
  serverExternalPackages: [
    "@mastra/core",
    "@mastra/duckdb",
    "@mastra/libsql",
    "@mastra/loggers",
    "@mastra/memory",
    "@mastra/observability",
    "@duckdb/node-api",
    "@duckdb/node-bindings",
    "@libsql/client",
    "libsql",
  ],
};

export default nextConfig;
