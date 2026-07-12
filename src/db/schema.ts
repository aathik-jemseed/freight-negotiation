import {
  date,
  integer,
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

export type Shipment = typeof shipments.$inferSelect;
export type NewShipment = typeof shipments.$inferInsert;
export type Carrier = typeof carriers.$inferSelect;
export type NewCarrier = typeof carriers.$inferInsert;
