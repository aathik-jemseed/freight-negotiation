import { createTool } from "@mastra/core/tools";
import { z } from "zod";

import { estimateDemoMarketRate } from "../../lib/negotiation/market-estimate";

// Explicit demo fallback for shipments without manually recorded portal evidence.
export const marketRateTool = createTool({
  id: "get-market-rate",
  description:
    "Produce a deterministic demo market range. This is not portal evidence.",
  inputSchema: z.object({
    origin: z.string().describe("Origin city/region"),
    destination: z.string().describe("Destination city/region"),
    weightKg: z.number().describe("Shipment weight in kilograms"),
    pickupDate: z.string().describe("Pickup date (ISO)"),
  }),
  outputSchema: z.object({
    low: z.number(),
    mid: z.number(),
    high: z.number(),
    currency: z.string(),
    evidenceType: z.literal("demo_heuristic"),
    source: z.string(),
    observedAt: z.null(),
    basis: z.string(),
  }),
  execute: async (inputData) => {
    return estimateDemoMarketRate(inputData);
  },
});
