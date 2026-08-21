import Link from "next/link";
import { DownloadIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type {
  EvaluationCaseResult,
  EvaluationRunResult,
} from "@/lib/evaluation";
import { loadEvaluationReport } from "@/lib/evaluation-data";
import { EXPERIMENTAL_CONDITION_LABELS } from "@/lib/negotiation/experiment";

export const dynamic = "force-dynamic";

export default async function EvaluationPage() {
  const report = await loadEvaluationReport();

  return (
    <div className="relative left-1/2 w-[calc(100vw-2rem)] max-w-7xl -translate-x-1/2 space-y-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-2xl space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">
            Evaluation report
          </h1>
          <p className="text-sm text-muted-foreground">
            Chapter 3 outcomes for cases where the incumbent, no-memory, and
            full-memory conditions have all reached a terminal result.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <a href="/api/experiments/export">
              <DownloadIcon />
              Export results CSV
            </a>
          </Button>
          <Button asChild variant="outline">
            <a href="/api/experiments/export?dataset=decisions">
              <DownloadIcon />
              Export decision audit CSV
            </a>
          </Button>
        </div>
      </header>

      <div className="rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground">
        <p>
          Incumbent-relative saving is calculated as incumbent final rate minus
          condition final rate. Carrier concession is shown separately as opening
          quote minus final rate. Failed negotiations retain their terminal process
          measures but have no final rate or saving and are never counted as
          zero-cost wins.
        </p>
      </div>

      {report.cases.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center">
          <p className="text-sm font-medium">No completed matched cases yet</p>
          <p className="mx-auto mt-1 max-w-lg text-sm text-muted-foreground">
            Complete both Bayesian conditions for a shipment with a recorded
            incumbent result. The report will include the case automatically.
          </p>
          <Button asChild variant="outline" className="mt-4">
            <Link href="/">View shipments</Link>
          </Button>
        </div>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Condition aggregates</CardTitle>
              <p className="max-w-3xl text-sm text-muted-foreground">
                Rates and savings are averaged only where an agreement produced a
                final rate. Agreement rate, rounds, and completion time include
                failures. Delivery uses the manually recorded realised duration
                where available, and currency groups are kept separate.
              </p>
            </CardHeader>
            <CardContent className="px-0 sm:px-6">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Condition</TableHead>
                      <TableHead>Currency</TableHead>
                      <TableHead className="text-right">Cases</TableHead>
                      <TableHead className="text-right">Mean final</TableHead>
                      <TableHead className="text-right">Median final</TableHead>
                      <TableHead className="text-right">Agreement</TableHead>
                      <TableHead className="text-right">Mean rounds</TableHead>
                      <TableHead className="text-right">Mean elapsed</TableHead>
                      <TableHead className="text-right">Mean saving</TableHead>
                      <TableHead className="text-right">Mean relative</TableHead>
                      <TableHead className="text-right">Mean delivery</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.aggregates.map((aggregate) => (
                      <TableRow
                        key={`${aggregate.condition}:${aggregate.currency}`}
                      >
                        <TableCell className="font-medium">
                          {EXPERIMENTAL_CONDITION_LABELS[aggregate.condition]}
                        </TableCell>
                        <TableCell>{aggregate.currency}</TableCell>
                        <TableCell className="text-right">
                          {aggregate.caseCount}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatMoneyOrDash(
                            aggregate.meanFinalRate,
                            aggregate.currency,
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatMoneyOrDash(
                            aggregate.medianFinalRate,
                            aggregate.currency,
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatPercent(aggregate.agreementRate)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatNumberOrDash(aggregate.meanRounds)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatElapsed(aggregate.meanCompletionMinutes)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatMoneyOrDash(
                            aggregate.meanAbsoluteSaving,
                            aggregate.currency,
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatPercentOrDash(aggregate.meanRelativeSaving)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatDays(aggregate.meanDeliveryDurationDays)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>

          <section className="space-y-4" aria-labelledby="matched-cases-heading">
            <div>
              <h2 id="matched-cases-heading" className="text-lg font-semibold">
                Completed matched cases
              </h2>
              <p className="text-sm text-muted-foreground">
                {report.cases.length} case{report.cases.length === 1 ? "" : "s"}
                , in shipment register order.
              </p>
            </div>
            {report.cases.map((evaluatedCase) => (
              <CaseResult key={evaluatedCase.id} evaluatedCase={evaluatedCase} />
            ))}
          </section>
        </>
      )}
    </div>
  );
}

function CaseResult({
  evaluatedCase,
}: {
  evaluatedCase: EvaluationCaseResult;
}) {
  const fullMemory = evaluatedCase.runs.find(
    (run) => run.condition === "full_memory",
  )!;

  return (
    <Card>
      <CardHeader className="gap-1">
        <CardTitle className="text-base">
          <Link
            href={`/shipments/${evaluatedCase.id}`}
            className="hover:underline"
          >
            {evaluatedCase.origin} → {evaluatedCase.destination}
          </Link>
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          Matched case {evaluatedCase.id}
        </p>
      </CardHeader>
      <CardContent className="space-y-5">
        <dl className="grid overflow-hidden rounded-lg border sm:grid-cols-2 lg:grid-cols-3">
          <ComparisonField
            label="Incumbent final"
            value={formatMoney(
              evaluatedCase.incumbentFinalRate,
              evaluatedCase.currency,
            )}
          />
          <ComparisonField
            label="No-memory final"
            value={formatMoneyOrFailure(
              evaluatedCase.noMemoryFinalRate,
              evaluatedCase.currency,
            )}
          />
          <ComparisonField
            label="Full-memory final"
            value={formatMoneyOrFailure(
              evaluatedCase.fullMemoryFinalRate,
              evaluatedCase.currency,
            )}
          />
          <ComparisonField
            label="Full-memory saving vs incumbent"
            value={formatMoneyOrDash(
              fullMemory.absoluteSavingVsIncumbent,
              evaluatedCase.currency,
            )}
          />
          <ComparisonField
            label="Full-memory relative saving"
            value={formatPercentOrDash(fullMemory.relativeSavingVsIncumbent)}
          />
          <ComparisonField
            label="Full-memory improvement vs no memory"
            value={formatMoneyOrDash(
              evaluatedCase.fullMemoryImprovementVsNoMemory,
              evaluatedCase.currency,
            )}
          />
        </dl>

        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Condition</TableHead>
                <TableHead>Result</TableHead>
                <TableHead className="text-right">Final rate</TableHead>
                <TableHead className="text-right">Saving vs incumbent</TableHead>
                <TableHead className="text-right">Relative saving</TableHead>
                <TableHead className="text-right">Opening concession</TableHead>
                <TableHead className="text-right">Rounds</TableHead>
                <TableHead className="text-right">Elapsed</TableHead>
                <TableHead className="text-right">Delivery</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {evaluatedCase.runs.map((run) => (
                <ConditionResultRow
                  key={run.condition}
                  run={run}
                  currency={evaluatedCase.currency}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

function ComparisonField({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-b p-3 last:border-b-0 sm:border-r lg:[&:nth-child(3n)]:border-r-0 lg:[&:nth-last-child(-n+3)]:border-b-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-sm font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function ConditionResultRow({
  run,
  currency,
}: {
  run: EvaluationRunResult;
  currency: string;
}) {
  return (
    <TableRow>
      <TableCell className="font-medium">
        {EXPERIMENTAL_CONDITION_LABELS[run.condition]}
      </TableCell>
      <TableCell>
        <Badge variant={run.agreement ? "default" : "destructive"}>
          {run.agreement ? "Agreement" : `Failure: ${run.outcome}`}
        </Badge>
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {formatMoneyOrDash(run.finalRate, currency)}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {formatMoneyOrDash(run.absoluteSavingVsIncumbent, currency)}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {formatPercentOrDash(run.relativeSavingVsIncumbent)}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {formatConcession(run, currency)}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {run.rounds ?? "—"}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {formatElapsed(run.elapsedMinutes)}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {formatDays(run.deliveryDurationDays)}
      </TableCell>
    </TableRow>
  );
}

function formatConcession(run: EvaluationRunResult, currency: string): string {
  if (
    run.openingConcession == null ||
    run.openingConcessionRelative == null
  ) {
    return "—";
  }
  return `${formatMoney(run.openingConcession, currency)} (${formatPercent(run.openingConcessionRelative)})`;
}

function formatMoneyOrFailure(value: number | null, currency: string): string {
  return value == null ? "Failure — no final rate" : formatMoney(value, currency);
}

function formatMoneyOrDash(value: number | null, currency: string): string {
  return value == null ? "—" : formatMoney(value, currency);
}

function formatMoney(value: number, currency: string): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatPercentOrDash(value: number | null): string {
  return value == null ? "—" : formatPercent(value);
}

function formatPercent(value: number): string {
  return new Intl.NumberFormat("en-GB", {
    style: "percent",
    maximumFractionDigits: 1,
  }).format(value);
}

function formatNumberOrDash(value: number | null): string {
  return value == null
    ? "—"
    : value.toLocaleString("en-GB", { maximumFractionDigits: 1 });
}

function formatElapsed(minutes: number | null): string {
  if (minutes == null) return "—";
  if (minutes < 60) return `${formatNumberOrDash(minutes)} min`;
  return `${formatNumberOrDash(minutes / 60)} hr`;
}

function formatDays(days: number | null): string {
  return days == null ? "—" : `${formatNumberOrDash(days)} days`;
}
