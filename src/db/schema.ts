import {
  date,
  integer,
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
  // Filled in by the webhook after a reply is classified + extracted.
  intent: replyIntent("intent"),
  quotedAmount: numeric("quoted_amount"),
  quotedCurrency: text("quoted_currency"),
  transitDays: integer("transit_days"),
  replyNotes: text("reply_notes"),
  replyText: text("reply_text"),
  repliedAt: timestamp("replied_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type Shipment = typeof shipments.$inferSelect;
export type NewShipment = typeof shipments.$inferInsert;
export type Carrier = typeof carriers.$inferSelect;
export type NewCarrier = typeof carriers.$inferInsert;
export type CarrierOutreach = typeof carrierOutreach.$inferSelect;
export type NewCarrierOutreach = typeof carrierOutreach.$inferInsert;
