import {
  date,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

export const shipmentStatus = pgEnum("shipment_status", [
  "requested",
  "negotiating",
  "booked",
  "cancelled",
]);

export const carrierStatus = pgEnum("carrier_status", ["active", "inactive"]);

export const shipments = pgTable("shipments", {
  id: uuid("id").primaryKey().defaultRandom(),
  origin: text("origin").notNull(),
  destination: text("destination").notNull(),
  weightKg: integer("weight_kg").notNull(),
  pickupDate: date("pickup_date").notNull(),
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
  "decline",
  "question",
  "other",
]);

// One row per rate-request email sent to a carrier for a shipment.
export const carrierOutreach = pgTable("carrier_outreach", {
  id: uuid("id").primaryKey().defaultRandom(),
  shipmentId: uuid("shipment_id")
    .notNull()
    .references(() => shipments.id, { onDelete: "cascade" }),
  carrierId: uuid("carrier_id")
    .notNull()
    .references(() => carriers.id, { onDelete: "cascade" }),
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
export type OutreachMessage = typeof outreachMessages.$inferSelect;
export type NewOutreachMessage = typeof outreachMessages.$inferInsert;
export type AppSettings = typeof appSettings.$inferSelect;
export type NewAppSettings = typeof appSettings.$inferInsert;
