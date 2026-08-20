import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";

import { deriveCommercialContext } from "../../lib/negotiation/limits";
import { resolveMarketEstimate } from "../../lib/negotiation/market-estimate";
import { buildCandidateRates, selectAction } from "../../lib/negotiation/solver";
import type {
  GameParams,
  MarketEstimate,
} from "../../lib/negotiation/types";

// ---------------------------------------------------------------------------
// Negotiation workflow — the decision engine (diagram boxes 2-4: Game
// Construction -> Negotiation Decision -> Carrier Response draft). It is pure on
// its inputs: the caller (the inbound-reply webhook) gathers the carrier's memory,
// structured history and competing quotes from the DB, runs this workflow, then
// persists the returned decision + draft prose. Keeping DB/side-effects out of the
// workflow means it also runs standalone in Studio for demos and replay.
// ---------------------------------------------------------------------------

const marketSchema = z.object({
  low: z.number(),
  mid: z.number(),
  high: z.number(),
  currency: z.string(),
  evidenceType: z.enum(["manual_portal", "demo_heuristic"]),
  source: z.string(),
  observedAt: z.string().nullable(),
  basis: z.string(),
});

const commercialSchema = z.object({
  customerRevenue: z.number(),
  targetRate: z.number(),
  maxRate: z.number(),
  deadline: z.string(),
});

// Context/stored shape of the game parameters (acceptance probs keyed by rate).
const gameParamsSchema = z.object({
  typeBelief: z.object({
    flexible: z.number(),
    marketAligned: z.number(),
    capacityConstrained: z.number(),
  }),
  reservationRate: z.object({ mean: z.number(), sd: z.number() }),
  concessionTendency: z.number(),
  serviceRisk: z.number(),
  memoryConfidence: z.number(),
  continuationValue: z.number(),
  acceptanceProbabilities: z.record(z.string(), z.number()),
  strategyHint: z.string().optional(),
  disclosureHint: z.string().optional(),
});

// The game agent's structured-output shape. Uses an ARRAY (not a record) for
// acceptance probabilities and nullable (not optional) hints, because OpenAI's
// strict response_format rejects `propertyNames`/optional properties. Converted to
// gameParamsSchema after the call.
const gameAgentSchema = z.object({
  typeBelief: z.object({
    flexible: z.number(),
    marketAligned: z.number(),
    capacityConstrained: z.number(),
  }),
  reservationRate: z.object({ mean: z.number(), sd: z.number() }),
  concessionTendency: z.number(),
  serviceRisk: z.number(),
  memoryConfidence: z.number(),
  continuationValue: z.number(),
  acceptanceProbabilities: z.array(
    z.object({ rate: z.number(), acceptProb: z.number() }),
  ),
  strategyHint: z.string().nullable(),
  disclosureHint: z.string().nullable(),
});

const decisionSchema = z.object({
  action: z.enum(["accept", "counteroffer", "reject", "escalate"]),
  proposedRate: z.number().nullable(),
  maxRate: z.number(),
  strategy: z.string(),
  marketDisclosure: z.string(),
  relationshipSignal: z.string(),
  urgencyDisclosure: z.string(),
  confidence: z.number(),
  reason: z.string(),
});

const euRowSchema = z.object({
  candidate: z.string(),
  rate: z.number().nullable(),
  acceptProb: z.number(),
  uS: z.number(),
  eu: z.number(),
});

const historyItemSchema = z.object({
  lane: z.string(),
  openingRate: z.number().nullable(),
  acceptedRate: z.number().nullable(),
  concessionPct: z.number().nullable(),
  rounds: z.number(),
  marketEvidenceUsed: z.boolean(),
  pickupOnTime: z.boolean().nullable(),
});

const competingQuoteSchema = z.object({
  carrierName: z.string(),
  rate: z.number(),
  currency: z.string(),
  reliability: z.number().nullable(),
});

// One schema threaded through every step: the seed is provided by the caller;
// computed fields are filled in as the workflow progresses.
const contextSchema = z.object({
  // --- seed (from the caller) ---
  carrier: z.object({
    id: z.string(),
    name: z.string(),
    contactName: z.string().nullable(),
  }),
  shipment: z.object({
    origin: z.string(),
    destination: z.string(),
    weightKg: z.number(),
    pickupDate: z.string(),
  }),
  profile: z.string(),
  history: z.array(historyItemSchema),
  competingQuotes: z.array(competingQuoteSchema),
  carrierQuote: z.number(),
  round: z.number(),
  writingStyle: z.string(),
  signOffName: z.string(),
  hasAlternative: z.boolean(),
  marketSnapshot: marketSchema.optional(),
  // --- computed ---
  marketEstimate: marketSchema.optional(),
  commercial: commercialSchema.optional(),
  candidateRates: z.array(z.number()).optional(),
  gameParams: gameParamsSchema.optional(),
  decision: decisionSchema.optional(),
  euTable: z.array(euRowSchema).optional(),
  draftOpening: z.string().optional(),
  draftClosing: z.string().optional(),
});

type Context = z.infer<typeof contextSchema>;

// Box 2 — Game Construction with market information. Builds the market picture,
// auto-derives the commercial limits and candidate rates, then asks the game agent
// to estimate the carrier-specific parameters G(i,t).
const constructGame = createStep({
  id: "construct-game",
  inputSchema: contextSchema,
  outputSchema: contextSchema,
  execute: async ({ inputData, mastra }) => {
    const ctx = inputData as Context;
    const marketEstimate = resolveMarketEstimate(
      ctx.shipment,
      ctx.marketSnapshot,
    );
    const commercial = deriveCommercialContext(
      marketEstimate,
      ctx.shipment.pickupDate,
    );
    const candidateRates = buildCandidateRates(
      ctx.carrierQuote,
      commercial.targetRate,
      commercial.maxRate,
    );

    const raw = await mastra
      .getAgent("negotiationGameAgent")
      .generate(buildGamePrompt(ctx, marketEstimate, commercial, candidateRates), {
        structuredOutput: { schema: gameAgentSchema },
      })
      .then((r) => r.object);

    // Array -> record keyed by rate string (what the solver looks up).
    const acceptanceProbabilities: Record<string, number> = {};
    for (const a of raw.acceptanceProbabilities) {
      acceptanceProbabilities[String(a.rate)] = a.acceptProb;
    }
    const gameParams: GameParams = {
      typeBelief: raw.typeBelief,
      reservationRate: raw.reservationRate,
      concessionTendency: raw.concessionTendency,
      serviceRisk: raw.serviceRisk,
      memoryConfidence: raw.memoryConfidence,
      continuationValue: raw.continuationValue,
      acceptanceProbabilities,
      strategyHint: raw.strategyHint ?? undefined,
      disclosureHint: raw.disclosureHint ?? undefined,
    };

    return { ...ctx, marketEstimate, commercial, candidateRates, gameParams };
  },
});

// Box 3 — Negotiation Decision. Deterministic solver over the estimated parameters.
const decide = createStep({
  id: "decide",
  inputSchema: contextSchema,
  outputSchema: contextSchema,
  execute: async ({ inputData }) => {
    const ctx = inputData as Context;
    if (!ctx.gameParams || !ctx.commercial || !ctx.candidateRates) {
      throw new Error("decide step reached without a constructed game");
    }
    const { decision, euTable } = selectAction({
      carrierQuote: ctx.carrierQuote,
      candidateRates: ctx.candidateRates,
      revenue: ctx.commercial.customerRevenue,
      targetRate: ctx.commercial.targetRate,
      maxRate: ctx.commercial.maxRate,
      round: ctx.round,
      params: ctx.gameParams,
      pickupDate: ctx.shipment.pickupDate,
      hasAlternative: ctx.hasAlternative,
    });
    return { ...ctx, decision, euTable };
  },
});

// Box 4 — Carrier Response. Drafts the accept/counter prose (opening + closing)
// via the communication agent. The exact rate line + greeting + sign-off are
// rendered deterministically by the caller, so the agent never touches the number.
// No draft is produced for reject/escalate (a human handles those).
const draftResponse = createStep({
  id: "draft-response",
  inputSchema: contextSchema,
  outputSchema: contextSchema,
  execute: async ({ inputData, mastra }) => {
    const ctx = inputData as Context;
    const decision = ctx.decision;
    if (!decision || (decision.action !== "accept" && decision.action !== "counteroffer")) {
      return ctx;
    }
    try {
      const prose = await mastra
        .getAgent("carrierCommunicationAgent")
        .generate(buildDraftPrompt(ctx, decision), {
          structuredOutput: {
            schema: z.object({ opening: z.string(), closing: z.string() }),
          },
        })
        .then((r) => r.object);
      return {
        ...ctx,
        draftOpening: prose.opening?.trim() ?? "",
        draftClosing: prose.closing?.trim() ?? "",
      };
    } catch {
      // Fall back to the renderer's default prose if drafting fails.
      return ctx;
    }
  },
});

export const negotiationWorkflow = createWorkflow({
  id: "negotiationWorkflow",
  inputSchema: contextSchema,
  outputSchema: contextSchema,
})
  .then(constructGame)
  .then(decide)
  .then(draftResponse)
  .commit();

// --- prompt builders --------------------------------------------------------

function buildGamePrompt(
  ctx: Context,
  market: MarketEstimate,
  commercial: { customerRevenue: number; targetRate: number; maxRate: number },
  candidateRates: number[],
): string {
  const historyText = ctx.history.length
    ? ctx.history
        .map(
          (h) =>
            `- ${h.lane}: opened ${fmt(h.openingRate)}, accepted ${fmt(
              h.acceptedRate,
            )}${h.concessionPct != null ? ` (concession ${(h.concessionPct * 100).toFixed(1)}%)` : ""}, ${h.rounds} round(s)${h.marketEvidenceUsed ? ", market evidence used" : ""}${h.pickupOnTime == null ? "" : h.pickupOnTime ? ", on-time" : ", late"}`,
        )
        .join("\n")
    : "(no prior completed negotiations on record)";

  const competingText = ctx.competingQuotes.length
    ? ctx.competingQuotes
        .map(
          (q) =>
            `- ${q.carrierName}: ${q.currency} ${q.rate}${q.reliability != null ? ` (reliability ${(q.reliability * 100).toFixed(0)}%)` : ""}`,
        )
        .join("\n")
    : "(no competing quotes on this shipment)";

  return `CARRIER: ${ctx.carrier.name}
Round: ${ctx.round}

CARRIER PROFILE (working memory):
${ctx.profile?.trim() || "(no profile yet)"}

STRUCTURED NEGOTIATION HISTORY (prior shipments with this carrier):
${historyText}

SHIPMENT:
- Lane: ${ctx.shipment.origin} → ${ctx.shipment.destination}
- Weight: ${ctx.shipment.weightKg} kg
- Pickup: ${ctx.shipment.pickupDate}

MARKET PICTURE Z(t):
- Market range: ${market.currency} ${market.low}–${market.high} (mid ${market.mid})
- Evidence: ${market.basis}
- Competing quotes (real, from other carriers on this shipment):
${competingText}

COMMERCIAL LIMITS (for context — do not disclose to the carrier):
- Customer revenue R: ${commercial.customerRevenue}
- Target rate: ${commercial.targetRate}
- Maximum authorised rate: ${commercial.maxRate}

THE CARRIER'S CURRENT QUOTE: ${ctx.carrierQuote}

CANDIDATE COUNTEROFFER RATES (estimate P(accept) for EACH of these exact rates, keyed by the number as a string): ${candidateRates.join(", ")}

Estimate the game parameters G(i,t) for this carrier this round.`;
}

function buildDraftPrompt(
  ctx: Context,
  decision: z.infer<typeof decisionSchema>,
): string {
  return `EMAIL TYPE: NEGOTIATION REPLY

WRITING STYLE:
${ctx.writingStyle}

Carrier: ${ctx.carrier.name}${ctx.carrier.contactName ? ` (contact: ${ctx.carrier.contactName})` : ""}
Carrier profile:
${ctx.profile?.trim() || "(no profile yet)"}

Lane (high level only): ${ctx.shipment.origin} → ${ctx.shipment.destination}

DECISION: ${decision.action}
DISCLOSURE POLICY:
- Market: ${decision.marketDisclosure}
- Relationship: ${decision.relationshipSignal}
- Urgency: ${decision.urgencyDisclosure}
Market range you may reference (never name a competitor, never state a number): ${
    ctx.marketEstimate
      ? `${ctx.marketEstimate.currency} ${ctx.marketEstimate.low}–${ctx.marketEstimate.high}`
      : "n/a"
  }

Write the opening and closing prose for the reply. The exact rate is added automatically on its own line — do NOT mention any number.`;
}

function fmt(n: number | null): string {
  return n == null ? "n/a" : String(n);
}
