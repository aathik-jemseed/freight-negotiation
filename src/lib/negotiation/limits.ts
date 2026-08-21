import { NEGOTIATION_CONFIG, type NegotiationConfig } from "./config";
import type { CommercialContext, MarketEstimate } from "./types";

// Auto-derives the commercial limits for a shipment from the market estimate plus
// the global margin settings (the "auto-derive from market" product decision). No
// per-shipment revenue/target/max input is required; the deadline reuses the
// shipment's pickup date. Pure (no DB) so the negotiation workflow can call it.
export function deriveCommercialContext(
  market: MarketEstimate,
  deadline: string,
  config: NegotiationConfig = NEGOTIATION_CONFIG,
): CommercialContext {
  const customerRevenue = round(market.mid * (1 + config.shipperMarginPct), config);
  const targetRate = round(market.mid, config);

  const ceilingFromMarket = market.high * (1 + config.ceilingBufferPct);
  const ceilingFromMargin = customerRevenue * (1 - config.minMarginPct);
  // An authorisation ceiling may be rounded down, never up: nearest rounding can
  // otherwise breach the minimum-margin or market-derived hard limit.
  const maxRate = floorToIncrement(
    Math.min(ceilingFromMarket, ceilingFromMargin),
    config,
  );

  return { customerRevenue, targetRate, maxRate, deadline };
}

function round(n: number, config: NegotiationConfig): number {
  return Math.round(n / config.rateRounding) * config.rateRounding;
}

function floorToIncrement(n: number, config: NegotiationConfig): number {
  return Math.floor(n / config.rateRounding) * config.rateRounding;
}
