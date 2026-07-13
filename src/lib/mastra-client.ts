import { MastraClient } from "@mastra/client-js";

// Talks to the Mastra server (run by `mastra dev` on :4111 in development, or a
// deployed Mastra endpoint in production via MASTRA_API_URL). This is the single
// source of truth for carrier working memory, shared by the UI, carrier
// selection, and the inbound-reply webhook. Server-side use only.
export const mastraClient = new MastraClient({
  baseUrl: process.env.MASTRA_API_URL || "http://localhost:4111",
});
