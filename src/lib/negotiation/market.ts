import { and, eq, ne, isNotNull } from "drizzle-orm";

import { db } from "@/db";
import { carrierOutreach, carriers } from "@/db/schema";
import type { CompetingQuote } from "./types";

// Re-exported for callers that want both the DB history and the pure derivation
// from one import.
export { deriveCommercialContext } from "./limits";

// The real cross-carrier history: the latest quote from every OTHER carrier
// contacted for the same shipment. Feeds the market picture Z(t) and the
// continuation value (value of switching). Never fabricated — only carriers that
// actually replied with a number appear here.
export async function getCompetingQuotes(
  scope: { experimentalRunId: string | null; shipmentId: string },
  excludeCarrierId: string,
): Promise<CompetingQuote[]> {
  const rows = await db
    .select({
      carrierName: carriers.name,
      rate: carrierOutreach.quotedAmount,
      currency: carrierOutreach.quotedCurrency,
      transitDays: carrierOutreach.transitDays,
    })
    .from(carrierOutreach)
    .innerJoin(carriers, eq(carrierOutreach.carrierId, carriers.id))
    .where(
      and(
        scope.experimentalRunId
          ? eq(carrierOutreach.experimentalRunId, scope.experimentalRunId)
          : eq(carrierOutreach.shipmentId, scope.shipmentId),
        ne(carrierOutreach.carrierId, excludeCarrierId),
        isNotNull(carrierOutreach.quotedAmount),
      ),
    );

  return rows
    .map((r) => ({
      carrierName: r.carrierName,
      rate: r.rate != null ? Number(r.rate) : NaN,
      currency: r.currency ?? "GBP",
      reliability: null,
      transitDays: r.transitDays,
    }))
    .filter((q) => Number.isFinite(q.rate));
}
