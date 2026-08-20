import { z } from "zod";

export const shipmentStatusValues = [
  "requested",
  "negotiating",
  "booked",
  "cancelled",
] as const;

export const marketSourceValues = [
  "Maersk",
  "Hapag-Lloyd",
  "Other",
] as const;

const optionalPositiveRate = (label: string) =>
  z.preprocess(
    (value) => (value === "" || value == null ? undefined : value),
    z.coerce
      .number({ message: `${label} must be a number` })
      .positive(`${label} must be greater than 0`)
      .optional(),
  );

const optionalPositiveInteger = (label: string) =>
  z.preprocess(
    (value) => (value === "" || value == null ? undefined : value),
    z.coerce
      .number({ message: `${label} must be a number` })
      .int(`${label} must be a whole number`)
      .positive(`${label} must be greater than 0`)
      .optional(),
  );

export const shipmentSchema = z
  .object({
    origin: z.string().trim().min(1, "Origin is required"),
    destination: z.string().trim().min(1, "Destination is required"),
    weightKg: z.coerce
      .number({ message: "Weight is required" })
      .int("Weight must be a whole number")
      .positive("Weight must be greater than 0"),
    pickupDate: z.string().min(1, "Pickup date is required"),
    requiredMaxTransitDays: optionalPositiveInteger(
      "Maximum transit duration",
    ),
    marketLowRate: optionalPositiveRate("Market low rate"),
    marketMidpoint: optionalPositiveRate("Market midpoint"),
    marketHighRate: optionalPositiveRate("Market high rate"),
    marketCurrency: z
      .string()
      .trim()
      .length(3, "Use a three-letter currency code")
      .transform((value) => value.toUpperCase())
      .default("GBP"),
    marketSource: z
      .union([z.enum(marketSourceValues), z.literal("")])
      .default(""),
    marketObservedAt: z.string().trim().default(""),
    incumbentCompanyFinalRate: optionalPositiveRate(
      "Incumbent company final rate",
    ),
    incumbentOutcomeNotes: z.string().trim().max(2000).default(""),
    status: z.enum(shipmentStatusValues).default("requested"),
  })
  .superRefine((data, ctx) => {
    const rates = [
      data.marketLowRate,
      data.marketMidpoint,
      data.marketHighRate,
    ];
    const hasMarketEvidence =
      rates.some((rate) => rate != null) ||
      data.marketSource !== "" ||
      data.marketObservedAt !== "";

    if (!hasMarketEvidence) return;

    const required: Array<
      [keyof typeof data, number | string | undefined, string]
    > = [
      ["marketLowRate", data.marketLowRate, "Market low rate is required"],
      ["marketMidpoint", data.marketMidpoint, "Market midpoint is required"],
      ["marketHighRate", data.marketHighRate, "Market high rate is required"],
      ["marketSource", data.marketSource, "Market source is required"],
      [
        "marketObservedAt",
        data.marketObservedAt,
        "Observation timestamp is required",
      ],
    ];

    for (const [path, value, message] of required) {
      if (value == null || value === "") {
        ctx.addIssue({ code: "custom", path: [path], message });
      }
    }

    if (
      data.marketLowRate != null &&
      data.marketMidpoint != null &&
      data.marketLowRate > data.marketMidpoint
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["marketMidpoint"],
        message: "Market midpoint must be at least the low rate",
      });
    }
    if (
      data.marketMidpoint != null &&
      data.marketHighRate != null &&
      data.marketMidpoint > data.marketHighRate
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["marketHighRate"],
        message: "Market high rate must be at least the midpoint",
      });
    }

    if (
      data.marketObservedAt &&
      !isValidUtcObservation(data.marketObservedAt)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["marketObservedAt"],
        message: "Enter a valid UTC observation date and time",
      });
    }
  });

function isValidUtcObservation(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return false;
  const date = new Date(`${value}:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 16) === value;
}

export function parseUtcObservation(value: string): Date {
  return new Date(`${value}:00Z`);
}

export type ShipmentInput = z.infer<typeof shipmentSchema>;
