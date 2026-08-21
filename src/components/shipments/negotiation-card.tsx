"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ChevronDownIcon, CheckIcon, XIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { NegotiationRound } from "@/db/schema";
import { EXPERIMENTAL_CONDITION_LABELS } from "@/lib/negotiation/experiment";
import type {
  BayesianAudit,
  EuTableRow,
  ExperimentalCondition,
  GameParams,
  MarketEstimate,
  NegotiationDecision,
  TypeBelief,
} from "@/lib/negotiation/types";
import {
  approveTerminalNegotiationDecision,
  approveNegotiationDecision,
  rejectNegotiationDecision,
} from "@/app/shipments/actions";
import {
  approveExperimentalDecision,
  rejectExperimentalDecision,
} from "@/app/shipments/experiment-actions";

export type NegotiationCardData = {
  id: string;
  condition: ExperimentalCondition;
  round: number;
  status: NegotiationRound["status"];
  carrierQuote: string | null;
  marketEstimate: MarketEstimate | null;
  gameParams: GameParams | null;
  decision: NegotiationDecision | null;
  euTable: EuTableRow[] | null;
  executedDecision: NegotiationDecision | null;
  wasOverridden: boolean;
  editedRate: string | null;
  draftSubject: string | null;
  draftBody: string | null;
};

const actionLabel: Record<NegotiationDecision["action"], string> = {
  counteroffer: "Counter",
  accept: "Accept",
  reject: "Reject / switch carrier",
  escalate: "Escalate to a human",
};

const statusBadge: Record<
  NegotiationRound["status"],
  "default" | "secondary" | "destructive" | "outline"
> = {
  pending: "default",
  approved: "secondary",
  executed: "secondary",
  sent: "secondary",
  rejected: "destructive",
  superseded: "outline",
};

export function NegotiationCard({
  round,
  mode = "live",
}: {
  round: NegotiationCardData;
  mode?: "live" | "manual";
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const d = round.decision;
  const [rate, setRate] = useState(
    d?.proposedRate != null ? String(d.proposedRate) : "",
  );

  if (!d) return null;

  const currency = round.marketEstimate?.currency ?? "GBP";
  const isEmail = d.action === "accept" || d.action === "counteroffer";
  const actionable = round.status === "pending";
  const enteredRate = Number(rate);
  const rateChanged =
    isEmail &&
    rate.trim() !== "" &&
    Number.isFinite(enteredRate) &&
    enteredRate !== d.proposedRate;
  const changedAcceptanceBecomesOffer = d.action === "accept" && rateChanged;
  const changedCounterBecomesAcceptance =
    d.action === "counteroffer" &&
    rateChanged &&
    enteredRate === numOrNull(round.carrierQuote);
  const legacyApproval =
    round.executedDecision == null &&
    (round.status === "approved" || round.status === "sent");

  function approve() {
    startTransition(async () => {
      const edited = Number(rate);
      const editedRate =
        isEmail &&
        rate.trim() !== "" &&
        Number.isFinite(edited) &&
        edited !== d?.proposedRate
          ? edited
          : undefined;
      const res =
        mode === "manual"
          ? await approveExperimentalDecision(round.id, { editedRate })
          : await approveNegotiationDecision(round.id, { editedRate });
      if (res?.error) {
        toast.error(res.error);
        return;
      }
      toast.success(
        mode === "manual"
          ? res.action === "counteroffer"
            ? "System offer approved"
            : "Decision approved and run closed"
          : res.action === "accept"
            ? "Accepted and booked"
            : "Counteroffer sent",
      );
      router.refresh();
    });
  }

  function reject() {
    startTransition(async () => {
      const res =
        mode === "manual"
          ? await rejectExperimentalDecision(round.id)
          : isEmail
            ? await rejectNegotiationDecision(round.id)
            : await approveTerminalNegotiationDecision(round.id);
      if (res?.error) {
        toast.error(res.error);
        return;
      }
      const nextCarrierName =
        "nextCarrierName" in res ? res.nextCarrierName : null;
      toast.success(
        nextCarrierName
          ? `Negotiation closed. Continue with ${nextCarrierName}.`
          : "Negotiation closed. No unresolved carriers remain.",
      );
      router.refresh();
    });
  }

  return (
    <div className="rounded-md border bg-card p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">
          {legacyApproval ? "Legacy stored decision" : "System recommendation"}
        </span>
        <Badge variant="secondary">
          {EXPERIMENTAL_CONDITION_LABELS[round.condition]}
        </Badge>
        <Badge variant="outline">Round {round.round}</Badge>
        <Badge variant={statusBadge[round.status]}>{round.status}</Badge>
        {round.wasOverridden ? <Badge variant="outline">human override</Badge> : null}
        {legacyApproval ? <Badge variant="outline">legacy audit</Badge> : null}
        <span className="ml-auto text-xs text-muted-foreground">
          confidence {Math.round((d.confidence ?? 0) * 100)}%
        </span>
      </div>

      <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-sm font-medium">
          {actionLabel[d.action]}
          {isEmail && d.proposedRate != null
            ? ` at ${money(d.proposedRate, currency)}`
            : ""}
        </span>
        <span className="text-xs text-muted-foreground">
          Carrier quote {money(numOrNull(round.carrierQuote), currency)}
          {round.marketEstimate
            ? ` · Market ${money(round.marketEstimate.low, currency)}–${money(
                round.marketEstimate.high,
                currency,
              )}`
            : ""}
          {` · Ceiling ${money(d.maxRate, currency)}`}
        </span>
      </div>

      <p className="mt-1 text-xs text-muted-foreground">{d.reason}</p>
      {legacyApproval ? (
        <p className="mt-1 text-xs text-muted-foreground">
          This approval predates separate recommendation and execution fields, so
          an earlier recommendation cannot be reconstructed.
        </p>
      ) : null}
      {round.wasOverridden && round.executedDecision ? (
        <div className="mt-3 rounded-md border border-amber-300/70 bg-amber-50/50 p-3 text-xs dark:border-amber-800 dark:bg-amber-950/20">
          <p className="font-medium">Human-authorised action</p>
          <p className="mt-1">
            {actionLabel[round.executedDecision.action]}
            {round.executedDecision.proposedRate != null
              ? ` at ${money(round.executedDecision.proposedRate, currency)}`
              : ""}
            {round.editedRate != null
              ? ` (edited rate ${money(Number(round.editedRate), currency)})`
              : ""}
          </p>
          <p className="mt-1 text-muted-foreground">
            The original recommendation and expected-utility rationale remain
            unchanged above.
          </p>
        </div>
      ) : null}
      {round.marketEstimate ? (
        <p className="mt-1 text-xs text-muted-foreground">
          Market evidence: {round.marketEstimate.basis}
        </p>
      ) : null}

      <Why round={round} currency={currency} />

      {mode === "live" && isEmail && round.draftBody ? (
        <Collapsible className="mt-1">
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="group -ml-2 h-auto gap-1.5 py-1 text-xs text-muted-foreground"
            >
              <ChevronDownIcon className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />
              Draft email
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-1">
            <div className="rounded-md border bg-muted/40 p-3">
              {round.draftSubject ? (
                <p className="text-xs font-medium">{round.draftSubject}</p>
              ) : null}
              <p className="mt-2 whitespace-pre-wrap text-xs text-muted-foreground">
                {round.draftBody}
              </p>
            </div>
          </CollapsibleContent>
        </Collapsible>
      ) : null}

      {actionable ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {isEmail ? (
            <>
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-muted-foreground">Rate</span>
                <Input
                  type="number"
                  value={rate}
                  onChange={(e) => setRate(e.target.value)}
                  disabled={isPending}
                  className="h-8 w-28"
                />
              </div>
               <Button size="sm" onClick={approve} disabled={isPending}>
                 <CheckIcon />
                  {mode === "manual"
                    ? changedAcceptanceBecomesOffer
                      ? "Approve offer"
                      : changedCounterBecomesAcceptance
                        ? "Approve & close"
                      : d.action === "accept"
                      ? "Approve & close"
                      : "Approve offer"
                    : changedAcceptanceBecomesOffer
                      ? "Approve & send"
                      : changedCounterBecomesAcceptance
                        ? "Approve & book"
                      : d.action === "accept"
                      ? "Approve & book"
                      : "Approve & send"}
               </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={reject}
                disabled={isPending}
              >
                <XIcon />
                {mode === "live" ? "Close & move next" : "Reject"}
              </Button>
              {changedAcceptanceBecomesOffer ? (
                <span className="basis-full text-xs text-muted-foreground">
                  Editing an accepted quote sends a counteroffer and keeps the run
                  open.
                </span>
              ) : changedCounterBecomesAcceptance ? (
                <span className="basis-full text-xs text-muted-foreground">
                  Matching the carrier quote accepts it and closes the run.
                </span>
              ) : null}
            </>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={mode === "manual" ? approve : reject}
              disabled={isPending}
            >
              {mode === "live" ? <XIcon /> : <CheckIcon />}
              {mode === "manual" ? "Approve & close" : "Close & move next"}
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}

// The auditable "why" — belief distribution, game parameters, and the full
// expected-utility comparison the solver used (mirrors the worked-example tables).
function Why({
  round,
  currency,
}: {
  round: NegotiationCardData;
  currency: string;
}) {
  const g = round.gameParams;
  const eu = round.euTable ?? [];
  if (!g && eu.length === 0) return null;

  return (
    <Collapsible className="mt-1">
      <CollapsibleTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="group -ml-2 h-auto gap-1.5 py-1 text-xs text-muted-foreground"
        >
          <ChevronDownIcon className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />
          Why this move
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3 pt-2">
        {g ? (
          <>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-3">
              {!g.bayesian ? (
                <>
                  <Belief label="flexible" v={g.typeBelief.flexible} />
                  <Belief label="market-aligned" v={g.typeBelief.marketAligned} />
                  <Belief
                    label="capacity-constrained"
                    v={g.typeBelief.capacityConstrained}
                  />
                </>
              ) : null}
              <Param
                label="reservation"
                value={`${money(g.reservationRate.mean, currency)} ± ${Math.round(
                  g.reservationRate.sd,
                )}`}
              />
              <Param label="concession" value={pct(g.concessionTendency)} />
              <Param label="service risk" value={pct(g.serviceRisk)} />
              <Param
                label={g.bayesian ? "memory weight" : "memory conf."}
                value={pct(g.memoryConfidence)}
              />
              <Param
                label="continuation V"
                value={money(g.continuationValue, currency)}
              />
              <Param
                label="disagreement V"
                value={money(g.disagreementValue, currency)}
              />
            </div>
            {g.bayesian ? (
              <BayesianAuditView audit={g.bayesian} currency={currency} />
            ) : null}
          </>
        ) : null}

        {eu.length ? (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Option</TableHead>
                  <TableHead className="text-right">P(accept)</TableHead>
                  <TableHead className="text-right">Revenue</TableHead>
                  <TableHead className="text-right">Carrier rate</TableHead>
                  <TableHead className="text-right">Service risk</TableHead>
                  <TableHead className="text-right">Delay</TableHead>
                  <TableHead className="text-right">Round</TableHead>
                  <TableHead className="text-right">Accepted payoff</TableHead>
                  <TableHead className="text-right">Future value</TableHead>
                  <TableHead className="text-right">Final EU</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {eu.map((r, i) => {
                  const finalExpectedUtility =
                    r.finalExpectedUtility ?? r.eu;
                  const best =
                    finalExpectedUtility ===
                    Math.max(...eu.map((x) => x.finalExpectedUtility ?? x.eu));
                  return (
                    <TableRow key={i} className={best ? "font-medium" : undefined}>
                      <TableCell>{r.candidate}</TableCell>
                      <TableCell className="text-right">
                        {(r.acceptProb * 100).toFixed(0)}%
                      </TableCell>
                      <TableCell className="text-right">
                        {money(r.revenue, currency)}
                      </TableCell>
                      <TableCell className="text-right">
                        {money(r.carrierRate ?? r.rate, currency)}
                      </TableCell>
                      <TableCell className="text-right">
                        {money(r.serviceRiskPenalty, currency)}
                      </TableCell>
                      <TableCell className="text-right">
                        {money(r.delayPenalty, currency)}
                      </TableCell>
                      <TableCell className="text-right">
                        {money(r.roundPenalty, currency)}
                      </TableCell>
                      <TableCell className="text-right">
                        {money(r.acceptedPayoff ?? r.uS, currency)}
                      </TableCell>
                      <TableCell className="text-right">
                        <span className="whitespace-nowrap">
                          {money(
                            r.continuationOrDisagreementValue,
                            currency,
                          )}
                          {r.futureValueKind
                            ? ` ${r.futureValueKind}`
                            : ""}
                        </span>
                      </TableCell>
                      <TableCell className="text-right">
                        {money(finalExpectedUtility, currency)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}

function BayesianAuditView({
  audit,
  currency,
}: {
  audit: BayesianAudit;
  currency: string;
}) {
  const stages: { label: string; belief: TypeBelief }[] = [
    { label: "Carrier prior", belief: audit.carrierPrior },
    { label: "Market prior", belief: audit.marketPrior },
    { label: "Pooled initial", belief: audit.pooledInitialBelief },
    ...(audit.previousPosterior
      ? [{ label: "Previous posterior", belief: audit.previousPosterior }]
      : []),
    { label: "Observation likelihood", belief: audit.observationLikelihoods },
    { label: "Current posterior", belief: audit.currentPosterior },
  ];
  const evidence = audit.evidence;
  const rates = Object.keys(audit.typeConditionedAcceptanceProbabilities).sort(
    (a, b) => Number(a) - Number(b),
  );

  return (
    <div className="mt-3 space-y-3 border-t pt-3">
      <div>
        <p className="text-xs font-medium">Current-round evidence</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Intent {evidence.intent} · quote {money(evidence.currentQuote, currency)}
          {evidence.previousQuote == null
            ? ""
            : ` · previous ${money(evidence.previousQuote, currency)}`}
          {evidence.concessionFromPreviousQuote == null
            ? ""
            : ` · concession ${money(evidence.concessionFromPreviousQuote, currency)} (${pct(evidence.concessionPctFromPreviousQuote ?? 0)})`}
          {evidence.transitDays == null
            ? ""
            : ` · transit ${evidence.transitDays} day${evidence.transitDays === 1 ? "" : "s"}`}
          {evidence.responseLatencyMinutes == null
            ? ""
            : ` · response ${formatLatency(evidence.responseLatencyMinutes)}`}
        </p>
        {evidence.notes ? (
          <p className="mt-1 text-xs text-muted-foreground">
            Notes: {evidence.notes}
          </p>
        ) : null}
      </div>

      <div>
        <p className="text-xs font-medium">Bayesian belief update</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Carrier memory weight {pct(audit.memoryConfidenceWeight)}
        </p>
        <Table className="mt-1 text-xs">
          <TableHeader>
            <TableRow>
              <TableHead>Stage</TableHead>
              <TableHead className="text-right">Flexible</TableHead>
              <TableHead className="text-right">Market</TableHead>
              <TableHead className="text-right">Capacity</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {stages.map((stage) => (
              <TableRow
                key={stage.label}
                className={
                  stage.label === "Current posterior" ? "font-medium" : undefined
                }
              >
                <TableCell>{stage.label}</TableCell>
                <ProbabilityCells belief={stage.belief} />
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <div>
        <p className="text-xs font-medium">Acceptance by carrier type</p>
        <Table className="mt-1 text-xs">
          <TableHeader>
            <TableRow>
              <TableHead>Rate</TableHead>
              <TableHead className="text-right">Flexible</TableHead>
              <TableHead className="text-right">Market</TableHead>
              <TableHead className="text-right">Capacity</TableHead>
              <TableHead className="text-right">Marginalized</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rates.map((rate) => {
              const byType =
                audit.typeConditionedAcceptanceProbabilities[rate];
              return (
                <TableRow key={rate}>
                  <TableCell>{money(Number(rate), currency)}</TableCell>
                  <ProbabilityCells belief={byType} />
                  <TableCell className="text-right font-medium">
                    {pct(audit.marginalizedAcceptanceProbabilities[rate] ?? 0)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function ProbabilityCells({ belief }: { belief: TypeBelief }) {
  return (
    <>
      <TableCell className="text-right">{pct(belief.flexible)}</TableCell>
      <TableCell className="text-right">{pct(belief.marketAligned)}</TableCell>
      <TableCell className="text-right">
        {pct(belief.capacityConstrained)}
      </TableCell>
    </>
  );
}

function Belief({ label, v }: { label: string; v: number }) {
  return (
    <div>
      <span className="text-muted-foreground">{label}</span>
      <div className="font-medium">{pct(v)}</div>
    </div>
  );
}

function Param({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span className="text-muted-foreground">{label}</span>
      <div className="font-medium">{value}</div>
    </div>
  );
}

function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

function formatLatency(minutes: number): string {
  if (minutes < 60) return `${Math.round(minutes)} min`;
  return `${(minutes / 60).toFixed(1)} hr`;
}

function numOrNull(s: string | null): number | null {
  if (s == null) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function money(
  amount: number | null | undefined,
  currency: string,
): string {
  if (amount == null) return "—";
  const symbol = currency === "GBP" ? "£" : currency === "USD" ? "$" : "";
  const value = Math.round(amount).toLocaleString();
  return symbol ? `${symbol}${value}` : `${value} ${currency}`;
}
