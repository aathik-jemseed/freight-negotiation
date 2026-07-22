import { createTool } from "@mastra/core/tools";
import { z } from "zod";

// Estimates a market all-in rate range for a lane. This is a deterministic
// heuristic STAND-IN for a real spot-rate API (e.g. DAT / Truckstop): the same
// lane + weight always yields the same range, so demos and traces are
// reproducible. The estimate feeds the negotiation game's market picture Z(t) and
// the auto-derived commercial limits. Swap `estimateMarketRate` for a real API
// call to productionize without touching the negotiation engine.
export const marketRateTool = createTool({
  id: "get-market-rate",
  description:
    "Estimate the current market all-in rate range (low/mid/high) for a freight lane.",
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
    basis: z.string(),
  }),
  execute: async (inputData) => {
    return estimateMarketRate(inputData);
  },
});

export function estimateMarketRate(input: {
  origin: string;
  destination: string;
  weightKg: number;
}): { low: number; mid: number; high: number; currency: string; basis: string } {
  const lane = `${input.origin.trim().toLowerCase()}->${input.destination
    .trim()
    .toLowerCase()}`;
  const h = hashString(lane);

  // Stable per-lane base rate in a realistic full-truckload band, nudged by weight.
  // Anchored to the £900–£1,900 range so the estimate is always comparable to the
  // rates carriers quote (a real spot-rate API would supply the true figure).
  const base = 900 + (h % 800); // 900..1699, stable per lane
  const weightFactor = 0.95 + (Math.min(input.weightKg, 26000) / 26000) * 0.2; // 0.95..1.15

  const mid = round10(base * weightFactor);
  const low = round10(mid * 0.955);
  const high = round10(mid * 1.045);

  return {
    low,
    mid,
    high,
    currency: "GBP",
    basis: "heuristic estimate (lane + weight); stand-in for a spot-rate API",
  };
}

function round10(n: number): number {
  return Math.round(n / 10) * 10;
}

// Deterministic FNV-1a hash so a given lane always maps to the same estimate.
function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
