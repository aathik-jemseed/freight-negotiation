"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { FlaskConicalIcon } from "lucide-react";
import { toast } from "sonner";

import {
  recordExperimentalResponse,
  startExperimentalRun,
} from "@/app/shipments/experiment-actions";
import {
  NegotiationCard,
  type NegotiationCardData,
} from "@/components/shipments/negotiation-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { ExperimentalRun } from "@/db/schema";
import { EXPERIMENTAL_CONDITION_LABELS } from "@/lib/negotiation/experiment";
import type {
  BayesianCondition,
  EuTableRow,
  GameParams,
  MarketEstimate,
  NegotiationDecision,
} from "@/lib/negotiation/types";

type CarrierOption = {
  id: string;
  name: string;
  email: string;
};

type ManualResponseData = {
  id: string;
  sequence: number;
  negotiationRound: number | null;
  intent: "quote" | "accept" | "decline" | "no_response";
  quotedRate: string | null;
  currency: string | null;
  transitDays: number | null;
  responseLatencyMinutes: string | null;
  notes: string | null;
  marketEstimate: MarketEstimate | null;
  gameParams: GameParams | null;
  decision: NegotiationDecision | null;
  euTable: EuTableRow[] | null;
  executedDecision: NegotiationDecision | null;
  wasOverridden: boolean;
  editedRate: string | null;
  decisionStatus: NegotiationCardData["status"] | null;
  createdAt: string;
};

export type ManualRunData = {
  id: string;
  condition: BayesianCondition;
  status: ExperimentalRun["status"];
  resultOutcome: ExperimentalRun["resultOutcome"];
  carrierName: string;
  startedAt: string | null;
  completedAt: string | null;
  responses: ManualResponseData[];
};

export function StartExperimentalRunForm({
  shipmentId,
  condition,
  carriers,
  matchedCarrierId,
}: {
  shipmentId: string;
  condition: BayesianCondition;
  carriers: CarrierOption[];
  matchedCarrierId: string | null;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [carrierId, setCarrierId] = useState(
    matchedCarrierId ?? carriers[0]?.id ?? "",
  );

  function start() {
    if (!carrierId) {
      toast.error("Select a carrier before starting the run");
      return;
    }
    startTransition(async () => {
      const result = await startExperimentalRun({
        shipmentId,
        condition,
        carrierId,
      });
      if ("error" in result) {
        toast.error(result.error);
        return;
      }
      toast.success(`${EXPERIMENTAL_CONDITION_LABELS[condition]} started`);
      router.refresh();
    });
  }

  if (carriers.length === 0) {
    return <span className="text-xs text-muted-foreground">No active carriers</span>;
  }

  return (
    <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
      <Select
        value={carrierId}
        onValueChange={setCarrierId}
        disabled={isPending || Boolean(matchedCarrierId)}
      >
        <SelectTrigger className="w-full sm:w-56" aria-label="Carrier">
          <SelectValue placeholder="Select carrier" />
        </SelectTrigger>
        <SelectContent>
          {carriers.map((carrier) => (
            <SelectItem key={carrier.id} value={carrier.id}>
              {carrier.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button onClick={start} disabled={isPending || !carrierId}>
        <FlaskConicalIcon />
        {isPending ? "Starting..." : "Start manual run"}
      </Button>
    </div>
  );
}

export function ManualExperimentRunner({
  runs,
  defaultCurrency,
}: {
  runs: ManualRunData[];
  defaultCurrency: string;
}) {
  if (runs.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Start either Bayesian condition above to record carrier responses here.
      </p>
    );
  }

  return (
    <div className="divide-y rounded-lg border">
      {runs.map((run) => (
        <ManualRunPanel
          key={run.id}
          run={run}
          defaultCurrency={defaultCurrency}
        />
      ))}
    </div>
  );
}

function ManualRunPanel({
  run,
  defaultCurrency,
}: {
  run: ManualRunData;
  defaultCurrency: string;
}) {
  const pendingDecision = run.responses.some(
    (response) => response.decisionStatus === "pending",
  );

  return (
    <section className="space-y-4 p-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">
              {EXPERIMENTAL_CONDITION_LABELS[run.condition]}
            </h3>
            <Badge variant={run.status === "completed" ? "default" : "secondary"}>
              {run.status.replace("_", " ")}
            </Badge>
            {run.resultOutcome ? (
              <Badge variant="outline">{run.resultOutcome}</Badge>
            ) : null}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Carrier: {run.carrierName}
            {run.startedAt ? `, started ${formatTimestamp(run.startedAt)}` : ""}
            {run.completedAt
              ? `, completed ${formatTimestamp(run.completedAt)}`
              : ""}
          </p>
        </div>
        <span className="text-xs text-muted-foreground">
          {run.responses.length} response{run.responses.length === 1 ? "" : "s"}
        </span>
      </div>

      {run.status === "in_progress" ? (
        pendingDecision ? (
          <p className="rounded-md bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
            Review the pending system decision before recording the next carrier
            response.
          </p>
        ) : (
          <ResponseForm runId={run.id} defaultCurrency={defaultCurrency} />
        )
      ) : null}

      {run.responses.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No carrier responses recorded yet.
        </p>
      ) : (
        <ol className="divide-y border-t">
          {run.responses.map((response) => (
            <li key={response.id} className="space-y-3 py-4 last:pb-0">
              <ResponseSummary response={response} />
              {response.decision && response.negotiationRound != null ? (
                <NegotiationCard
                  mode="manual"
                  round={{
                    id: response.id,
                    condition: run.condition,
                    round: response.negotiationRound,
                    status: response.decisionStatus ?? "pending",
                    carrierQuote: response.quotedRate,
                    marketEstimate: response.marketEstimate,
                    gameParams: response.gameParams,
                    decision: response.decision,
                    euTable: response.euTable,
                    executedDecision: response.executedDecision,
                    wasOverridden: response.wasOverridden,
                    editedRate: response.editedRate,
                    draftSubject: null,
                    draftBody: null,
                  }}
                />
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function ResponseForm({
  runId,
  defaultCurrency,
}: {
  runId: string;
  defaultCurrency: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [intent, setIntent] = useState<ManualResponseData["intent"]>("quote");
  const [quotedRate, setQuotedRate] = useState("");
  const [currency, setCurrency] = useState(defaultCurrency);
  const [transitDays, setTransitDays] = useState("");
  const [latency, setLatency] = useState("");
  const [notes, setNotes] = useState("");
  const isQuote = intent === "quote";

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const responseLatencyMinutes = Number(latency);
    if (!Number.isFinite(responseLatencyMinutes) || responseLatencyMinutes < 0) {
      toast.error("Enter response latency in minutes");
      return;
    }
    const rate = quotedRate === "" ? null : Number(quotedRate);
    if (isQuote && (rate == null || !Number.isFinite(rate) || rate <= 0)) {
      toast.error("Enter a positive quoted rate");
      return;
    }

    startTransition(async () => {
      const result = await recordExperimentalResponse(runId, {
        intent,
        quotedRate: isQuote ? rate : null,
        currency: currency.trim() || null,
        transitDays: positiveIntegerOrNull(transitDays),
        responseLatencyMinutes,
        notes: notes.trim() || null,
      });
      if ("error" in result) {
        toast.error(result.error);
        return;
      }
      toast.success(
        isQuote ? "Quote recorded and decision generated" : "Response recorded",
      );
      setQuotedRate("");
      setTransitDays("");
      setLatency("");
      setNotes("");
      router.refresh();
    });
  }

  return (
    <form onSubmit={submit} className="space-y-4 rounded-lg bg-muted/35 p-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="grid gap-1.5">
          <Label htmlFor={`${runId}-intent`}>Intent</Label>
          <Select
            value={intent}
            onValueChange={(value) =>
              setIntent(value as ManualResponseData["intent"])
            }
            disabled={isPending}
          >
            <SelectTrigger id={`${runId}-intent`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="quote">Quote</SelectItem>
              <SelectItem value="accept">Accept system offer</SelectItem>
              <SelectItem value="decline">Decline</SelectItem>
              <SelectItem value="no_response">No response</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${runId}-rate`}>Quoted rate</Label>
          <Input
            id={`${runId}-rate`}
            type="number"
            min="0.01"
            step="0.01"
            value={quotedRate}
            onChange={(event) => setQuotedRate(event.target.value)}
            disabled={isPending || !isQuote}
            required={isQuote}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${runId}-currency`}>Currency</Label>
          <Input
            id={`${runId}-currency`}
            value={currency}
            onChange={(event) => setCurrency(event.target.value.toUpperCase())}
            maxLength={3}
            disabled={isPending}
            required={isQuote}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${runId}-transit`}>Transit days</Label>
          <Input
            id={`${runId}-transit`}
            type="number"
            min="1"
            step="1"
            value={transitDays}
            onChange={(event) => setTransitDays(event.target.value)}
            disabled={isPending}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${runId}-latency`}>Response latency (min)</Label>
          <Input
            id={`${runId}-latency`}
            type="number"
            min="0"
            step="0.1"
            value={latency}
            onChange={(event) => setLatency(event.target.value)}
            disabled={isPending}
            required
          />
        </div>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${runId}-notes`}>Notes or conditions</Label>
        <Textarea
          id={`${runId}-notes`}
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          placeholder="Validity, surcharges, capacity, or other stated conditions"
          rows={2}
          disabled={isPending}
        />
      </div>
      <div className="flex justify-end">
        <Button type="submit" disabled={isPending}>
          {isPending
            ? isQuote
              ? "Running decision..."
              : "Recording..."
            : "Record response"}
        </Button>
      </div>
    </form>
  );
}

function ResponseSummary({ response }: { response: ManualResponseData }) {
  const details = [
    response.quotedRate && response.currency
      ? `${response.currency} ${Number(response.quotedRate).toLocaleString()}`
      : null,
    response.transitDays != null
      ? `${response.transitDays} transit day${response.transitDays === 1 ? "" : "s"}`
      : null,
    response.responseLatencyMinutes != null
      ? `${Number(response.responseLatencyMinutes).toLocaleString()} min latency`
      : null,
  ].filter(Boolean);

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">Response {response.sequence}</span>
          <Badge variant="outline">{response.intent.replace("_", " ")}</Badge>
        </div>
        {details.length ? (
          <p className="text-xs text-muted-foreground">{details.join(", ")}</p>
        ) : null}
        {response.notes ? (
          <p className="whitespace-pre-wrap text-sm text-muted-foreground">
            {response.notes}
          </p>
        ) : null}
      </div>
      <time className="text-xs text-muted-foreground">
        {formatTimestamp(response.createdAt)}
      </time>
    </div>
  );
}

function positiveIntegerOrNull(value: string): number | null {
  if (!value) return null;
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function formatTimestamp(value: string): string {
  return new Date(value).toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
