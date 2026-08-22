import {
  boolean,
  date,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import type {
  EuTableRow,
  GameParams,
  MatchedCaseSnapshot,
  MarketEstimate,
  NegotiationDecision,
  ResponseTimeSummary,
} from "../lib/negotiation/types";
import { EXPERIMENTAL_CONDITIONS } from "../lib/negotiation/types";

export const shipmentStatus = pgEnum("shipment_status", [
  "requested",
  "negotiating",
  "booked",
  "cancelled",
]);

export const carrierStatus = pgEnum("carrier_status", ["active", "inactive"]);

export const experimentalCondition = pgEnum(
  "experimental_condition",
  EXPERIMENTAL_CONDITIONS,
);

export const experimentalRunStatus = pgEnum("experimental_run_status", [
  "not_started",
  "in_progress",
  "completed",
]);

export const experimentalExecutionMode = pgEnum("experimental_execution_mode", [
  "manual",
  "live",
]);

export const experimentalResponseIntent = pgEnum(
  "experimental_response_intent",
  ["quote", "accept", "decline", "no_response"],
);

export const shipments = pgTable("shipments", {
  id: uuid("id").primaryKey().defaultRandom(),
  origin: text("origin").notNull(),
  destination: text("destination").notNull(),
  weightKg: integer("weight_kg").notNull(),
  pickupDate: date("pickup_date").notNull(),
  requiredMaxTransitDays: integer("required_max_transit_days"),
  marketLowRate: numeric("market_low_rate"),
  marketMidpoint: numeric("market_midpoint"),
  marketHighRate: numeric("market_high_rate"),
  marketCurrency: text("market_currency"),
  marketSource: text("market_source"),
  marketObservedAt: timestamp("market_observed_at", { withTimezone: true }),
  incumbentCompanyFinalRate: numeric("incumbent_company_final_rate"),
  incumbentOutcomeNotes: text("incumbent_outcome_notes"),
  matchedCaseSnapshot: jsonb("matched_case_snapshot").$type<MatchedCaseSnapshot>(),
  inputsFrozenAt: timestamp("inputs_frozen_at", { withTimezone: true }),
  status: shipmentStatus("status").notNull().default("requested"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const carriers = pgTable("carriers", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  mcNumber: text("mc_number"),
  contactName: text("contact_name"),
  email: text("email").notNull(),
  phone: text("phone"),
  status: carrierStatus("status").notNull().default("active"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const outreachStatus = pgEnum("outreach_status", [
  "sent",
  "replied",
  "failed",
]);

export const replyIntent = pgEnum("reply_intent", [
  "quote",
  "accept",
  "decline",
  "question",
  "other",
]);

// Final resolution of a carrier negotiation (denormalized onto the outreach row
// for quick UI badges; the live/pending decision lives on negotiation_rounds).
export const negotiationOutcome = pgEnum("negotiation_outcome", [
  "agreed",
  "rejected",
  "expired",
]);

// Exactly three rows per shipment: the manually recorded incumbent result and
// the two Bayesian conditions. This is intentionally not a generic experiment
// model; it stores only the Chapter 3 run lifecycle and terminal measures.
export const experimentalRuns = pgTable(
  "experimental_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shipmentId: uuid("shipment_id")
      .notNull()
      .references(() => shipments.id, { onDelete: "cascade" }),
    condition: experimentalCondition("condition").notNull(),
    status: experimentalRunStatus("status").notNull().default("not_started"),
    executionMode: experimentalExecutionMode("execution_mode"),
    // The manually selected bilateral carrier. Retained on rejected/expired runs
    // as well as agreements so matched-condition exports identify the counterpart.
    resultCarrierId: uuid("result_carrier_id").references(() => carriers.id, {
      onDelete: "set null",
    }),
    resultOutcome: negotiationOutcome("result_outcome"),
    openingRate: numeric("opening_rate"),
    finalRate: numeric("final_rate"),
    totalConcession: numeric("total_concession"),
    concessionPct: numeric("concession_pct"),
    rounds: integer("rounds"),
    responseTimeSummary: jsonb("response_time_summary").$type<ResponseTimeSummary>(),
    // Manually recorded realised service duration. Kept separate from transit
    // estimates stated in carrier quotes.
    deliveryDurationDays: integer("delivery_duration_days"),
    deliveryOnTime: boolean("delivery_on_time"),
    serviceCancelled: boolean("service_cancelled"),
    claimOrServiceFailure: boolean("claim_or_service_failure"),
    unexpectedSurchargeAmount: numeric("unexpected_surcharge_amount"),
    serviceOutcomeNotes: text("service_outcome_notes"),
    serviceOutcomeRecordedAt: timestamp("service_outcome_recorded_at", {
      withTimezone: true,
    }),
    notes: text("notes"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("experimental_runs_shipment_condition_idx").on(
      table.shipmentId,
      table.condition,
    ),
  ],
);

// Lifecycle of a single decision (turn). A decision starts "pending" human
// approval; a later carrier reply that arrives first "supersedes" it.
export const negotiationRoundStatus = pgEnum("negotiation_round_status", [
  "pending",
  "approved",
  "executed",
  "sent",
  "rejected",
  "superseded",
]);

// Manual dissertation observations are intentionally separate from Resend
// outreach. A quote can carry the same game, decision, and expected-utility audit
// as a live round, while non-quote responses only record the observed outcome.
export const experimentalRunResponses = pgTable(
  "experimental_run_responses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    experimentalRunId: uuid("experimental_run_id")
      .notNull()
      .references(() => experimentalRuns.id, { onDelete: "cascade" }),
    sequence: integer("sequence").notNull(),
    negotiationRound: integer("negotiation_round"),
    intent: experimentalResponseIntent("intent").notNull(),
    quotedRate: numeric("quoted_rate"),
    currency: text("currency"),
    transitDays: integer("transit_days"),
    responseLatencyMinutes: numeric("response_latency_minutes"),
    notes: text("notes"),
    marketEstimate: jsonb("market_estimate").$type<MarketEstimate>(),
    gameParams: jsonb("game_params").$type<GameParams>(),
    // Immutable system recommendation. Human approval is recorded separately so
    // an edited rate never rewrites the expected-utility explanation.
    decision: jsonb("decision").$type<NegotiationDecision>(),
    euTable: jsonb("eu_table").$type<EuTableRow[]>(),
    executedDecision: jsonb("executed_decision").$type<NegotiationDecision>(),
    wasOverridden: boolean("was_overridden").notNull().default(false),
    editedRate: numeric("edited_rate"),
    decisionStatus: negotiationRoundStatus("decision_status"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("experimental_responses_run_sequence_idx").on(
      table.experimentalRunId,
      table.sequence,
    ),
  ],
);

// One row per rate-request email sent to a carrier for a shipment.
export const carrierOutreach = pgTable("carrier_outreach", {
  id: uuid("id").primaryKey().defaultRandom(),
  shipmentId: uuid("shipment_id")
    .notNull()
    .references(() => shipments.id, { onDelete: "cascade" }),
  carrierId: uuid("carrier_id")
    .notNull()
    .references(() => carriers.id, { onDelete: "cascade" }),
  experimentalRunId: uuid("experimental_run_id").references(
    () => experimentalRuns.id,
    { onDelete: "cascade" },
  ),
  condition: experimentalCondition("condition")
    .notNull()
    .default("full_memory"),
  // Unique token embedded in the reply-to address to correlate inbound replies.
  replyToken: text("reply_token").notNull().unique(),
  resendEmailId: text("resend_email_id"),
  status: outreachStatus("status").notNull().default("sent"),
  // Why the selection agent picked this carrier for this shipment. Null when the
  // agent wasn't consulted (e.g. few enough carriers to contact all) or fell back.
  selectionRationale: jsonb("selection_rationale").$type<{
    benefit: string;
    downside: string;
  }>(),
  // Denormalized summary of the latest reply, classified + extracted by the
  // webhook. Full message bodies live in `outreach_messages`; these fields power
  // the outreach row's badges and the carrier-memory update ("latest reply wins").
  intent: replyIntent("intent"),
  quotedAmount: numeric("quoted_amount"),
  quotedCurrency: text("quoted_currency"),
  transitDays: integer("transit_days"),
  replyNotes: text("reply_notes"),
  repliedAt: timestamp("replied_at"),
  // Set once the negotiation for this outreach resolves. Null while in progress.
  negotiationOutcome: negotiationOutcome("negotiation_outcome"),
  // Distinguishes a censored alternative from a carrier non-response when another
  // carrier in the same live run is selected first.
  closedBecauseSelected: boolean("closed_because_selected")
    .notNull()
    .default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const messageDirection = pgEnum("message_direction", [
  "outbound",
  "inbound",
]);

// One row per message exchanged with a carrier for an outreach: the initial
// rate-request (outbound) plus every reply (inbound), oldest-first by createdAt.
// Appended, never overwritten, so the full back-and-forth is preserved.
export const outreachMessages = pgTable("outreach_messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  outreachId: uuid("outreach_id")
    .notNull()
    .references(() => carrierOutreach.id, { onDelete: "cascade" }),
  direction: messageDirection("direction").notNull(),
  // Set on outbound messages; null on inbound replies.
  subject: text("subject"),
  body: text("body").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// One row per negotiation turn (round) for an outreach. Appended, never
// overwritten — the full round-by-round decision trail with the game parameters
// and expected-utility table, so every move the Negotiation Agent makes is
// auditable and reproducible. The draft email is held here until a human approves
// it (status "pending" -> "approved"/"sent"); a reply that arrives while a
// decision is still pending marks it "superseded".
export const negotiationRounds = pgTable("negotiation_rounds", {
  id: uuid("id").primaryKey().defaultRandom(),
  outreachId: uuid("outreach_id")
    .notNull()
    .references(() => carrierOutreach.id, { onDelete: "cascade" }),
  condition: experimentalCondition("condition")
    .notNull()
    .default("full_memory"),
  // 1 for the carrier's first quote, incremented each subsequent reply.
  round: integer("round").notNull(),
  // The carrier's all-in quote this turn responds to.
  carrierQuote: numeric("carrier_quote"),
  // Market picture Z(t) used this turn.
  marketEstimate: jsonb("market_estimate").$type<MarketEstimate>(),
  // Carrier-specific game parameters G(i,t), including the deterministic Bayesian
  // audit built from the game agent's bounded estimates.
  gameParams: jsonb("game_params").$type<GameParams>(),
  // The structured decision handed to the communication agent (solver output).
  // This remains immutable if a human approves a different rate.
  decision: jsonb("decision").$type<NegotiationDecision>(),
  // Per-candidate expected-utility breakdown from the solver.
  euTable: jsonb("eu_table").$type<EuTableRow[]>(),
  // The action actually authorised by the human. An override stores the edited
  // rate explicitly while preserving the system recommendation above.
  executedDecision: jsonb("executed_decision").$type<NegotiationDecision>(),
  wasOverridden: boolean("was_overridden").notNull().default(false),
  editedRate: numeric("edited_rate"),
  // The drafted accept/counter email, awaiting approval before it is sent. The
  // opening/closing prose is kept separately so an edited rate re-renders the
  // deterministic rate line without re-invoking the drafting agent.
  draftSubject: text("draft_subject"),
  draftBody: text("draft_body"),
  draftOpening: text("draft_opening"),
  draftClosing: text("draft_closing"),
  status: negotiationRoundStatus("status").notNull().default("pending"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// One row per completed carrier negotiation, including unsuccessful outcomes.
// Only full-memory runs write these rows, so they are the persistent structured
// evidence used to construct the carrier's NEXT shipment game.
export const carrierNegotiationOutcomes = pgTable(
  "carrier_negotiation_outcomes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    carrierId: uuid("carrier_id")
      .notNull()
      .references(() => carriers.id, { onDelete: "cascade" }),
    experimentalRunId: uuid("experimental_run_id").references(
      () => experimentalRuns.id,
      { onDelete: "cascade" },
    ),
    outreachId: uuid("outreach_id").references(() => carrierOutreach.id, {
      onDelete: "cascade",
    }),
    lane: text("lane").notNull(),
    currency: text("currency"),
    openingRate: numeric("opening_rate"),
    finalRate: numeric("final_rate"),
    acceptedRate: numeric("accepted_rate"),
    totalConcession: numeric("total_concession"),
    concessionPct: numeric("concession_pct"),
    rounds: integer("rounds").notNull(),
    terminalOutcome: negotiationOutcome("terminal_outcome"),
    responseTimeSummary: jsonb("response_time_summary").$type<ResponseTimeSummary>(),
    marketEvidenceUsed: boolean("market_evidence_used").notNull().default(false),
    deliveryDurationDays: integer("delivery_duration_days"),
    requiredMaxTransitDays: integer("required_max_transit_days"),
    // Retains the original column name so existing prototype outcomes keep their
    // on-time value while the application uses the broader delivery semantics.
    deliveryOnTime: boolean("pickup_on_time"),
    serviceCancelled: boolean("service_cancelled"),
    claimOrServiceFailure: boolean("claim_or_service_failure"),
    unexpectedSurchargeAmount: numeric("unexpected_surcharge_amount"),
    serviceOutcomeNotes: text("service_outcome_notes"),
    serviceOutcomeRecordedAt: timestamp("service_outcome_recorded_at", {
      withTimezone: true,
    }),
    negotiationReflection: text("negotiation_reflection"),
    negotiationReflectedAt: timestamp("negotiation_reflected_at", {
      withTimezone: true,
    }),
    serviceReflection: text("service_reflection"),
    serviceReflectedAt: timestamp("service_reflected_at", {
      withTimezone: true,
    }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("carrier_outcomes_outreach_idx").on(table.outreachId),
    uniqueIndex("carrier_outcomes_run_carrier_idx").on(
      table.experimentalRunId,
      table.carrierId,
    ),
  ],
);

// Single-row app configuration (id is always SETTINGS_ID). Holds the user-editable
// writing style + sign-off used when drafting outbound carrier emails.
export const appSettings = pgTable("app_settings", {
  id: text("id").primaryKey(),
  writingStyle: text("writing_style").notNull(),
  signOffName: text("sign_off_name").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export type Shipment = typeof shipments.$inferSelect;
export type NewShipment = typeof shipments.$inferInsert;
export type Carrier = typeof carriers.$inferSelect;
export type NewCarrier = typeof carriers.$inferInsert;
export type CarrierOutreach = typeof carrierOutreach.$inferSelect;
export type NewCarrierOutreach = typeof carrierOutreach.$inferInsert;
export type ExperimentalRun = typeof experimentalRuns.$inferSelect;
export type NewExperimentalRun = typeof experimentalRuns.$inferInsert;
export type ExperimentalRunResponse =
  typeof experimentalRunResponses.$inferSelect;
export type NewExperimentalRunResponse =
  typeof experimentalRunResponses.$inferInsert;
export type OutreachMessage = typeof outreachMessages.$inferSelect;
export type NewOutreachMessage = typeof outreachMessages.$inferInsert;
export type NegotiationRound = typeof negotiationRounds.$inferSelect;
export type NewNegotiationRound = typeof negotiationRounds.$inferInsert;
export type CarrierNegotiationOutcome =
  typeof carrierNegotiationOutcomes.$inferSelect;
export type NewCarrierNegotiationOutcome =
  typeof carrierNegotiationOutcomes.$inferInsert;
export type AppSettings = typeof appSettings.$inferSelect;
export type NewAppSettings = typeof appSettings.$inferInsert;
