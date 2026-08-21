import Link from "next/link";
import { notFound } from "next/navigation";
import { asc, desc, eq, inArray } from "drizzle-orm";
import { ArrowLeftIcon, ChevronDownIcon, DownloadIcon } from "lucide-react";

import { db } from "@/db";
import {
  carrierOutreach,
  carriers,
  experimentalRunResponses,
  experimentalRuns,
  negotiationRounds,
  outreachMessages,
  shipments,
} from "@/db/schema";
import type {
  CarrierOutreach,
  ExperimentalRun,
  Shipment,
} from "@/db/schema";
import {
  NegotiationCard,
  type NegotiationCardData,
} from "@/components/shipments/negotiation-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { CarrierEmailThread } from "@/components/shipments/carrier-email-thread";
import { CarrierLifecycleActions } from "@/components/shipments/carrier-lifecycle-actions";
import { ContactCarriersButton } from "@/components/shipments/contact-carriers-button";
import {
  ManualExperimentRunner,
  StartExperimentalRunForm,
  type ManualRunData,
} from "@/components/shipments/manual-experiment-runner";
import { ShipmentFormDialog } from "@/components/shipments/request-shipment-dialog";
import { OutcomeMetricsForm } from "@/components/shipments/outcome-metrics-form";
import { formatDate } from "@/lib/format";
import { ensureExperimentalRuns } from "@/lib/experiments";
import { EXPERIMENTAL_CONDITION_LABELS } from "@/lib/negotiation/experiment";
import type {
  BayesianCondition,
  ExperimentalCondition,
} from "@/lib/negotiation/types";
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
  accept: "default",
  decline: "destructive",
  question: "secondary",
  other: "outline",
};

const runStatusVariant: Record<
  ExperimentalRun["status"],
  "default" | "secondary" | "outline"
> = {
  not_started: "outline",
  in_progress: "secondary",
  completed: "default",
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

  const runs = await ensureExperimentalRuns(shipment);

  const carrierCandidates = shipment.matchedCaseSnapshot
    ? await db
        .select()
        .from(carriers)
        .where(
          inArray(
            carriers.id,
            shipment.matchedCaseSnapshot.carriers.map((carrier) => carrier.carrierId),
          ),
        )
    : await db
        .select()
        .from(carriers)
        .where(eq(carriers.status, "active"))
        .orderBy(asc(carriers.createdAt));
  const candidateById = new Map(
    carrierCandidates.map((carrier) => [carrier.id, carrier]),
  );
  const orderedCarrierCandidates = shipment.matchedCaseSnapshot
    ? shipment.matchedCaseSnapshot.carriers
        .map((carrier) => candidateById.get(carrier.carrierId))
        .filter((carrier): carrier is (typeof carrierCandidates)[number] =>
          Boolean(carrier),
        )
    : carrierCandidates;
  const matchedCarrierId =
    runs.find(
      (run) =>
        run.condition !== "incumbent_baseline" && run.resultCarrierId != null,
    )?.resultCarrierId ?? null;
  const matchedExecutionMode = runs.find(
    (run) =>
      run.condition !== "incumbent_baseline" && run.executionMode != null,
  )?.executionMode;

  const marketEvidence =
    manualMarketEstimateFromShipment(shipment) ??
    estimateDemoMarketRate(shipment);
  const hasManualMarketEvidence =
    marketEvidence.evidenceType === "manual_portal";

  const outreach = await db
    .select({
      id: carrierOutreach.id,
      condition: carrierOutreach.condition,
      experimentalRunId: carrierOutreach.experimentalRunId,
      status: carrierOutreach.status,
      intent: carrierOutreach.intent,
      quotedAmount: carrierOutreach.quotedAmount,
      quotedCurrency: carrierOutreach.quotedCurrency,
      transitDays: carrierOutreach.transitDays,
      replyNotes: carrierOutreach.replyNotes,
      selectionRationale: carrierOutreach.selectionRationale,
      repliedAt: carrierOutreach.repliedAt,
      createdAt: carrierOutreach.createdAt,
      negotiationOutcome: carrierOutreach.negotiationOutcome,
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
      condition: negotiationRounds.condition,
      outreachId: negotiationRounds.outreachId,
      round: negotiationRounds.round,
      status: negotiationRounds.status,
      carrierQuote: negotiationRounds.carrierQuote,
      marketEstimate: negotiationRounds.marketEstimate,
      gameParams: negotiationRounds.gameParams,
      decision: negotiationRounds.decision,
      euTable: negotiationRounds.euTable,
      executedDecision: negotiationRounds.executedDecision,
      wasOverridden: negotiationRounds.wasOverridden,
      editedRate: negotiationRounds.editedRate,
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

  const roundsByOutreach = new Map<string, NegotiationCardData[]>();
  for (const r of negotiationRows) {
    const rounds = roundsByOutreach.get(r.outreachId);
    if (rounds) rounds.push(r);
    else roundsByOutreach.set(r.outreachId, [r]);
  }

  const manualResponseRows = await db
    .select({ response: experimentalRunResponses })
    .from(experimentalRunResponses)
    .innerJoin(
      experimentalRuns,
      eq(experimentalRunResponses.experimentalRunId, experimentalRuns.id),
    )
    .where(eq(experimentalRuns.shipmentId, shipment.id))
    .orderBy(
      asc(experimentalRunResponses.experimentalRunId),
      asc(experimentalRunResponses.sequence),
    );
  const responsesByRun = new Map<
    string,
    (typeof manualResponseRows)[number]["response"][]
  >();
  for (const { response } of manualResponseRows) {
    const responses = responsesByRun.get(response.experimentalRunId);
    if (responses) responses.push(response);
    else responsesByRun.set(response.experimentalRunId, [response]);
  }
  const manualRuns: ManualRunData[] = runs
    .filter(
      (run): run is typeof run & { condition: BayesianCondition } =>
        run.condition !== "incumbent_baseline" &&
        run.status !== "not_started" &&
        (run.executionMode === "manual" ||
          (run.executionMode == null && responsesByRun.has(run.id))) &&
        run.resultCarrierId != null,
    )
    .map((run) => ({
      id: run.id,
      condition: run.condition,
      status: run.status,
      resultOutcome: run.resultOutcome,
      carrierName: candidateById.get(run.resultCarrierId!)?.name ?? "Unknown carrier",
      startedAt: run.startedAt?.toISOString() ?? null,
      completedAt: run.completedAt?.toISOString() ?? null,
      responses: (responsesByRun.get(run.id) ?? []).map((response) => ({
        id: response.id,
        sequence: response.sequence,
        negotiationRound: response.negotiationRound,
        intent: response.intent,
        quotedRate: response.quotedRate,
        currency: response.currency,
        transitDays: response.transitDays,
        responseLatencyMinutes: response.responseLatencyMinutes,
        notes: response.notes,
        marketEstimate: response.marketEstimate,
        gameParams: response.gameParams,
        decision: response.decision,
        euTable: response.euTable,
        executedDecision: response.executedDecision,
        wasOverridden: response.wasOverridden,
        editedRate: response.editedRate,
        decisionStatus: response.decisionStatus,
        createdAt: response.createdAt.toISOString(),
      })),
    }));

  return (
    <div className="space-y-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <Link href="/">
          <ArrowLeftIcon />
          Back to shipments
        </Link>
      </Button>

      <Card>
        <CardHeader className="flex flex-col items-start justify-between gap-3 sm:flex-row">
          <CardTitle className="flex items-center gap-3">
            {shipment.origin} → {shipment.destination}
            <Badge variant="outline">{shipment.status}</Badge>
          </CardTitle>
          <div className="flex w-full flex-wrap gap-2 sm:w-auto sm:justify-end">
            <Button asChild variant="outline">
              <a href={`/api/experiments/export?shipmentId=${shipment.id}`}>
                <DownloadIcon />
                Export results
              </a>
            </Button>
            <Button asChild variant="outline">
              <a
                href={`/api/experiments/export?shipmentId=${shipment.id}&dataset=decisions`}
              >
                <DownloadIcon />
                Export decision audit
              </a>
            </Button>
            <ShipmentFormDialog
              shipment={shipment}
              trigger={<Button variant="outline">Edit</Button>}
            />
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
        <CardHeader className="flex flex-col items-start justify-between gap-3 sm:flex-row">
          <div className="space-y-1">
            <CardTitle className="text-base">Matched evaluation evidence</CardTitle>
            <p className="text-sm text-muted-foreground">
              This shipment is one matched case. Its manual market evidence and
              commercial configuration are reused by both Bayesian conditions.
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
          {shipment.inputsFrozenAt ? (
            <p className="mt-4 text-sm text-muted-foreground">
              Inputs frozen {formatDate(shipment.inputsFrozenAt)} before the first
              Bayesian run. Later carrier-memory changes do not alter this case.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Experimental conditions</CardTitle>
          <p className="max-w-3xl text-sm text-muted-foreground">
            The company result is entered manually. The two Bayesian runs use the
            same frozen shipment, carriers, market snapshot, limits, candidate-rate
            generator, utility weights, and deterministic solver.
          </p>
        </CardHeader>
        <CardContent>
          <div className="divide-y rounded-lg border">
            {runs
              .sort(
                (a, b) =>
                  conditionOrder(a.condition) - conditionOrder(b.condition),
              )
              .map((run) => (
                <ExperimentalRunRow
                  key={run.id}
                   run={run}
                   shipmentId={shipment.id}
                   shipmentStatus={shipment.status}
                  currency={marketEvidence.currency}
                  incumbentRate={
                    shipment.incumbentCompanyFinalRate
                      ? Number(shipment.incumbentCompanyFinalRate)
                      : null
                  }
                   hasManualMarketEvidence={hasManualMarketEvidence}
                   carriers={orderedCarrierCandidates.map((carrier) => ({
                     id: carrier.id,
                     name: carrier.name,
                     email: carrier.email,
                   }))}
                   matchedCarrierId={matchedCarrierId}
                   matchedExecutionMode={matchedExecutionMode ?? null}
                  />
              ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Manual experimental runner</CardTitle>
          <p className="max-w-3xl text-sm text-muted-foreground">
            Record observed carrier responses without sending email. Quotes run the
            same game constructor and deterministic solver as live replies, then
            pause for researcher approval.
          </p>
        </CardHeader>
        <CardContent>
          <ManualExperimentRunner
            runs={manualRuns}
            defaultCurrency={marketEvidence.currency}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Live Resend outreach</CardTitle>
          <p className="text-sm text-muted-foreground">
            Operational email history is shown separately and is never created by
            the manual experimental runner.
          </p>
        </CardHeader>
        <CardContent>
          {outreach.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No live carrier emails have been sent for this shipment.
            </p>
          ) : (
            <ul className="divide-y">
              {outreach.map((row) => {
                const quote = formatQuote(row.quotedAmount, row.quotedCurrency);
                const negotiationHistory = roundsByOutreach.get(row.id) ?? [];
                const latestRound = negotiationHistory.at(-1);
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
                        <Badge variant="outline">
                          {EXPERIMENTAL_CONDITION_LABELS[row.condition]}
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
                      {row.negotiationOutcome ? (
                        <p className="text-xs text-muted-foreground">
                          Result: {row.negotiationOutcome}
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
                    {row.negotiationOutcome == null &&
                    latestRound?.status !== "pending" ? (
                      <CarrierLifecycleActions outreachId={row.id} />
                    ) : null}
                    {negotiationHistory.length > 0 ? (
                      <Collapsible
                        defaultOpen={negotiationHistory.some(
                          (round) => round.status === "pending",
                        )}
                      >
                        <CollapsibleTrigger asChild>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="group -ml-2 h-auto gap-1.5 py-1 text-xs text-muted-foreground"
                          >
                            <ChevronDownIcon className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />
                            Negotiation history ({negotiationHistory.length} round
                            {negotiationHistory.length === 1 ? "" : "s"})
                          </Button>
                        </CollapsibleTrigger>
                        <CollapsibleContent className="space-y-3 pt-2">
                          {negotiationHistory.map((round) => (
                            <NegotiationCard key={round.id} round={round} />
                          ))}
                        </CollapsibleContent>
                      </Collapsible>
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

function ExperimentalRunRow({
  run,
  shipmentId,
  shipmentStatus,
  currency,
  incumbentRate,
  hasManualMarketEvidence,
  carriers,
  matchedCarrierId,
  matchedExecutionMode,
}: {
  run: ExperimentalRun;
  shipmentId: string;
  shipmentStatus: Shipment["status"];
  currency: string;
  incumbentRate: number | null;
  hasManualMarketEvidence: boolean;
  carriers: Array<{ id: string; name: string; email: string }>;
  matchedCarrierId: string | null;
  matchedExecutionMode: "manual" | "live" | null;
}) {
  const isBayesian = run.condition !== "incumbent_baseline";
  const finalRate = run.finalRate == null ? null : Number(run.finalRate);
  const saving =
    isBayesian && incumbentRate != null && finalRate != null
      ? incumbentRate - finalRate
      : null;

  return (
    <section className="grid gap-3 p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold">
            {EXPERIMENTAL_CONDITION_LABELS[run.condition]}
          </h3>
          <Badge variant={runStatusVariant[run.status]}>
            {run.status.replace("_", " ")}
          </Badge>
          {run.resultOutcome ? (
            <Badge variant="outline">{run.resultOutcome}</Badge>
          ) : null}
          {run.executionMode ? (
            <Badge variant="outline">{run.executionMode}</Badge>
          ) : null}
        </div>
        <p className="max-w-3xl text-xs text-muted-foreground">
          {conditionDescription(run.condition)}
        </p>
        {run.condition === "incumbent_baseline" && run.notes ? (
          <p className="whitespace-pre-wrap text-xs text-muted-foreground">
            {run.notes}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-3 sm:justify-end">
        {finalRate != null ? (
          <div className="text-left sm:text-right">
            <p className="text-sm font-semibold">
              {formatMoney(finalRate, currency)}
            </p>
            <p className="text-xs text-muted-foreground">
              {saving == null
                ? isBayesian
                  ? "Final negotiated result"
                  : "Final company result"
                : `${saving >= 0 ? "Saving" : "Increase"} ${formatMoney(Math.abs(saving), currency)} vs incumbent`}
              {run.rounds != null
                ? ` · ${run.rounds} round${run.rounds === 1 ? "" : "s"}`
                : ""}
            </p>
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">No result recorded</span>
        )}
        {isBayesian && run.status === "not_started" ? (
          hasManualMarketEvidence ? (
            <div className="flex flex-col gap-2">
              {matchedExecutionMode !== "live" ? (
                <StartExperimentalRunForm
                  shipmentId={shipmentId}
                  condition={run.condition as BayesianCondition}
                  carriers={carriers}
                  matchedCarrierId={matchedCarrierId}
                />
              ) : null}
              {matchedExecutionMode == null ? (
                <span className="text-center text-xs text-muted-foreground sm:text-right">
                  or
                </span>
              ) : null}
              {matchedExecutionMode !== "manual" ? (
                <ContactCarriersButton
                  shipmentId={shipmentId}
                  condition={run.condition as BayesianCondition}
                />
              ) : null}
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">
              Manual market snapshot required
            </span>
          )
        ) : null}
      </div>
      {shipmentStatus === "booked" &&
      run.status === "completed" &&
      run.resultOutcome === "agreed" ? (
        <div className="sm:col-span-2">
          <OutcomeMetricsForm
            runId={run.id}
            isIncumbent={run.condition === "incumbent_baseline"}
            initialOpeningRate={numberOrNull(run.openingRate)}
            initialRounds={run.rounds}
            initialElapsedMinutes={elapsedMinutes(run.startedAt, run.completedAt)}
            initialDays={run.deliveryDurationDays}
            initialOnTime={run.deliveryOnTime}
            initialCancelled={run.serviceCancelled}
            initialClaimOrFailure={run.claimOrServiceFailure}
            initialUnexpectedSurcharge={numberOrNull(
              run.unexpectedSurchargeAmount,
            )}
            initialServiceNotes={run.serviceOutcomeNotes}
          />
        </div>
      ) : null}
    </section>
  );
}

function conditionDescription(condition: ExperimentalCondition): string {
  switch (condition) {
    case "incumbent_baseline":
      return "Actual company outcome entered manually; no company rule engine is simulated.";
    case "bayesian_no_memory":
      return "Current shipment, market, and round evidence only. Cross-shipment memory is withheld and memory confidence is fixed at 0%.";
    case "full_memory":
      return "Uses the carrier profile and structured history frozen when this matched case began.";
  }
}

function conditionOrder(condition: ExperimentalCondition): number {
  return [
    "incumbent_baseline",
    "bayesian_no_memory",
    "full_memory",
  ].indexOf(condition);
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

function numberOrNull(value: string | null): number | null {
  if (value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function elapsedMinutes(startedAt: Date | null, completedAt: Date | null) {
  if (!startedAt || !completedAt) return null;
  const elapsed = (completedAt.getTime() - startedAt.getTime()) / 60_000;
  return elapsed >= 0 ? elapsed : null;
}
