import type { MarketEstimate } from "./types";

type ShipmentMarketFields = {
  marketLowRate: string | null;
  marketMidpoint: string | null;
  marketHighRate: string | null;
  marketCurrency: string | null;
  marketSource: string | null;
  marketObservedAt: Date | null;
};

type ShipmentLane = {
  origin: string;
  destination: string;
  weightKg: number;
};

export function manualMarketEstimateFromShipment(
  shipment: ShipmentMarketFields,
): MarketEstimate | null {
  const low = Number(shipment.marketLowRate);
  const mid = Number(shipment.marketMidpoint);
  const high = Number(shipment.marketHighRate);
  if (
    shipment.marketLowRate == null ||
    shipment.marketMidpoint == null ||
    shipment.marketHighRate == null ||
    !shipment.marketCurrency ||
    !shipment.marketSource ||
    !shipment.marketObservedAt ||
    !Number.isFinite(low) ||
    !Number.isFinite(mid) ||
    !Number.isFinite(high) ||
    low <= 0 ||
    low > mid ||
    mid > high
  ) {
    return null;
  }

  const observedAt = shipment.marketObservedAt.toISOString();
  return {
    low,
    mid,
    high,
    currency: shipment.marketCurrency,
    evidenceType: "manual_portal",
    source: shipment.marketSource,
    observedAt,
    basis: `Manual portal evidence from ${shipment.marketSource}, observed ${observedAt}`,
  };
}

export function resolveMarketEstimate(
  shipment: ShipmentLane,
  manualSnapshot?: MarketEstimate,
): MarketEstimate {
  return manualSnapshot ?? estimateDemoMarketRate(shipment);
}

export function estimateDemoMarketRate(
  input: ShipmentLane,
): MarketEstimate & {
  evidenceType: "demo_heuristic";
  observedAt: null;
} {
  const lane = `${input.origin.trim().toLowerCase()}->${input.destination
    .trim()
    .toLowerCase()}`;
  const h = hashString(lane);
  const base = 900 + (h % 800);
  const weightFactor =
    0.95 + (Math.min(input.weightKg, 26000) / 26000) * 0.2;

  const mid = round10(base * weightFactor);
  const low = round10(mid * 0.955);
  const high = round10(mid * 1.045);

  return {
    low,
    mid,
    high,
    currency: "GBP",
    evidenceType: "demo_heuristic",
    source: "Demo lane and weight heuristic",
    observedAt: null,
    basis:
      "Demo fallback only: deterministic lane and weight heuristic; not portal evidence",
  };
}

function round10(n: number): number {
  return Math.round(n / 10) * 10;
}

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
