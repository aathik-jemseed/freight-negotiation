import Link from "next/link";
import { notFound } from "next/navigation";
import { asc, desc, eq } from "drizzle-orm";
import { ArrowLeftIcon } from "lucide-react";

import { db } from "@/db";
import {
  carrierOutreach,
  carriers,
  negotiationRounds,
  outreachMessages,
  shipments,
} from "@/db/schema";
import type { CarrierOutreach } from "@/db/schema";
import {
  NegotiationCard,
  type NegotiationCardData,
} from "@/components/shipments/negotiation-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ContactCarriersButton } from "@/components/shipments/contact-carriers-button";
import { CarrierEmailThread } from "@/components/shipments/carrier-email-thread";
import { ShipmentFormDialog } from "@/components/shipments/request-shipment-dialog";
import { formatDate } from "@/lib/format";
import {
  estimateDemoMarketRate,
  manualMarketEstimateFromShipment,
} from "@/lib/negotiation/market-estimate";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const outreachStatusVariant: Record<
  CarrierOutreach["status"],
  "default" | "secondary" | "destructive" | "outline"
> = {
  sent: "secondary",
  replied: "default",
  failed: "destructive",
};

const intentVariant: Record<
  NonNullable<CarrierOutreach["intent"]>,
  "default" | "secondary" | "destructive" | "outline"
> = {
  quote: "default",
  decline: "destructive",
  question: "secondary",
  other: "outline",
};

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium">{value}</dd>
    </div>
  );
}

function formatQuote(amount: string | null, currency: string | null) {
  if (amount == null) return null;
  const num = Number(amount);
  const value = Number.isNaN(num) ? amount : num.toLocaleString();
  return `${currency ? `${currency} ` : ""}${value}`;
}

export default async function ShipmentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();

  const [shipment] = await db
    .select()
    .from(shipments)
    .where(eq(shipments.id, id))
    .limit(1);

  if (!shipment) notFound();

  const marketEvidence =
    manualMarketEstimateFromShipment(shipment) ??
    estimateDemoMarketRate(shipment);
  const hasManualMarketEvidence =
    marketEvidence.evidenceType === "manual_portal";

  const outreach = await db
    .select({
      id: carrierOutreach.id,
      status: carrierOutreach.status,
      intent: carrierOutreach.intent,
      quotedAmount: carrierOutreach.quotedAmount,
      quotedCurrency: carrierOutreach.quotedCurrency,
      transitDays: carrierOutreach.transitDays,
      replyNotes: carrierOutreach.replyNotes,
      selectionRationale: carrierOutreach.selectionRationale,
      repliedAt: carrierOutreach.repliedAt,
      createdAt: carrierOutreach.createdAt,
      carrierName: carriers.name,
      carrierEmail: carriers.email,
    })
    .from(carrierOutreach)
    .innerJoin(carriers, eq(carrierOutreach.carrierId, carriers.id))
    .where(eq(carrierOutreach.shipmentId, id))
    .orderBy(desc(carrierOutreach.createdAt));

  // Full message history for this shipment's outreach, oldest-first, grouped by
  // outreach id so each carrier row can render its own thread.
  const messages = await db
    .select({
      outreachId: outreachMessages.outreachId,
      direction: outreachMessages.direction,
      subject: outreachMessages.subject,
      body: outreachMessages.body,
      createdAt: outreachMessages.createdAt,
    })
    .from(outreachMessages)
    .innerJoin(
      carrierOutreach,
      eq(outreachMessages.outreachId, carrierOutreach.id),
    )
    .where(eq(carrierOutreach.shipmentId, id))
    .orderBy(asc(outreachMessages.createdAt));

  const messagesByOutreach = new Map<string, typeof messages>();
  for (const message of messages) {
    const thread = messagesByOutreach.get(message.outreachId);
    if (thread) thread.push(message);
    else messagesByOutreach.set(message.outreachId, [message]);
  }

  // Latest negotiation decision per outreach (asc by round -> last write wins).
  const negotiationRows = await db
    .select({
      id: negotiationRounds.id,
      outreachId: negotiationRounds.outreachId,
      round: negotiationRounds.round,
      status: negotiationRounds.status,
      carrierQuote: negotiationRounds.carrierQuote,
      marketEstimate: negotiationRounds.marketEstimate,
      gameParams: negotiationRounds.gameParams,
      decision: negotiationRounds.decision,
      euTable: negotiationRounds.euTable,
      draftSubject: negotiationRounds.draftSubject,
      draftBody: negotiationRounds.draftBody,
    })
    .from(negotiationRounds)
    .innerJoin(
      carrierOutreach,
      eq(negotiationRounds.outreachId, carrierOutreach.id),
    )
    .where(eq(carrierOutreach.shipmentId, id))
    .orderBy(asc(negotiationRounds.round));

  const latestRoundByOutreach = new Map<string, NegotiationCardData>();
  for (const r of negotiationRows) {
    latestRoundByOutreach.set(r.outreachId, r);
  }

  return (
    <div className="space-y-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <Link href="/">
          <ArrowLeftIcon />
          Back to shipments
        </Link>
      </Button>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-3">
          <CardTitle className="flex items-center gap-3">
            {shipment.origin} → {shipment.destination}
            <Badge variant="outline">{shipment.status}</Badge>
          </CardTitle>
          <div className="flex flex-wrap justify-end gap-2">
            <ShipmentFormDialog
              shipment={shipment}
              trigger={<Button variant="outline">Edit</Button>}
            />
            {shipment.status === "requested" ? (
              <ContactCarriersButton shipmentId={shipment.id} />
            ) : null}
          </div>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <Field label="Origin" value={shipment.origin} />
            <Field label="Destination" value={shipment.destination} />
            <Field
              label="Weight"
              value={`${shipment.weightKg.toLocaleString()} kg`}
            />
            <Field label="Pickup date" value={formatDate(shipment.pickupDate)} />
            <Field
              label="Maximum transit"
              value={
                shipment.requiredMaxTransitDays == null
                  ? "Not specified"
                  : `${shipment.requiredMaxTransitDays} day${shipment.requiredMaxTransitDays === 1 ? "" : "s"}`
              }
            />
            <Field label="Status" value={shipment.status} />
            <Field label="Created" value={formatDate(shipment.createdAt)} />
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle className="text-base">Matched evaluation evidence</CardTitle>
            <p className="text-sm text-muted-foreground">
              This shipment is one evaluation case. Its market snapshot is reused
              for every negotiation round.
            </p>
          </div>
          <Badge variant={hasManualMarketEvidence ? "secondary" : "outline"}>
            {hasManualMarketEvidence
              ? "Manual portal evidence"
              : "Demo fallback"}
          </Badge>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <Field label="Market source" value={marketEvidence.source} />
            <Field
              label="Observed at"
              value={
                marketEvidence.observedAt
                  ? formatUtcTimestamp(marketEvidence.observedAt)
                  : "Not applicable to demo fallback"
              }
            />
            <Field
              label="Market range"
              value={formatMarketRange(marketEvidence)}
            />
            <Field
              label="Incumbent company final rate"
              value={
                shipment.incumbentCompanyFinalRate
                  ? formatMoney(
                      Number(shipment.incumbentCompanyFinalRate),
                      marketEvidence.currency,
                    )
                  : "Not recorded"
              }
            />
            <div className="col-span-2 space-y-1">
              <dt className="text-sm text-muted-foreground">
                Incumbent outcome notes
              </dt>
              <dd className="whitespace-pre-wrap text-sm font-medium">
                {shipment.incumbentOutcomeNotes || "No notes recorded"}
              </dd>
            </div>
          </dl>
          {!hasManualMarketEvidence ? (
            <p className="mt-4 text-sm text-muted-foreground">
              No portal observation is stored. Negotiation uses the deterministic
              lane-and-weight heuristic for demonstration only.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Carrier outreach</CardTitle>
        </CardHeader>
        <CardContent>
          {outreach.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No carriers contacted yet.
              {shipment.status === "requested"
                ? " Use “Contact carriers” to request rates."
                : ""}
            </p>
          ) : (
            <ul className="divide-y">
              {outreach.map((row) => {
                const quote = formatQuote(row.quotedAmount, row.quotedCurrency);
                return (
                  <li
                    key={row.id}
                    className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0"
                  >
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium">
                          {row.carrierName}
                        </span>
                        <Badge variant={outreachStatusVariant[row.status]}>
                          {row.status}
                        </Badge>
                        {row.intent ? (
                          <Badge variant={intentVariant[row.intent]}>
                            {row.intent}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {row.carrierEmail}
                      </p>
                      {row.selectionRationale ? (
                        <div className="space-y-0.5 text-xs">
                          <p className="font-medium text-muted-foreground">
                            Why picked
                          </p>
                          <p>
                            <span className="text-muted-foreground">
                              Benefit:{" "}
                            </span>
                            {row.selectionRationale.benefit}
                          </p>
                          <p className="text-muted-foreground">
                            Downside: {row.selectionRationale.downside}
                          </p>
                        </div>
                      ) : null}
                      {row.replyNotes ? (
                        <p className="text-sm text-muted-foreground">
                          {row.replyNotes}
                        </p>
                      ) : null}
                    </div>
                    <div className="space-y-1 text-sm sm:text-right">
                      {quote ? (
                        <div className="font-semibold">{quote}</div>
                      ) : (
                        <div className="text-muted-foreground">No quote yet</div>
                      )}
                      {row.transitDays != null ? (
                        <div className="text-xs text-muted-foreground">
                          {row.transitDays} day
                          {row.transitDays === 1 ? "" : "s"} transit
                        </div>
                      ) : null}
                      <div className="text-xs text-muted-foreground">
                        {row.repliedAt
                          ? `Replied ${formatDate(row.repliedAt)}`
                          : `Sent ${formatDate(row.createdAt)}`}
                      </div>
                    </div>
                    </div>
                    {latestRoundByOutreach.has(row.id) ? (
                      <NegotiationCard round={latestRoundByOutreach.get(row.id)!} />
                    ) : null}
                    <CarrierEmailThread
                      messages={messagesByOutreach.get(row.id) ?? []}
                      carrierEmail={row.carrierEmail}
                      status={row.status}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function formatUtcTimestamp(value: string): string {
  return `${new Date(value).toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  })} UTC`;
}

function formatMarketRange(market: {
  low: number;
  mid: number;
  high: number;
  currency: string;
}): string {
  return `${formatMoney(market.low, market.currency)} – ${formatMoney(
    market.high,
    market.currency,
  )} (mid ${formatMoney(market.mid, market.currency)})`;
}

function formatMoney(value: number, currency: string): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency,
    maximumFractionDigits: 2,
  }).format(value);
}
