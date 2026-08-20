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
import type {
  EuTableRow,
  GameParams,
  MarketEstimate,
  NegotiationDecision,
} from "@/lib/negotiation/types";
import {
  approveNegotiationDecision,
  rejectNegotiationDecision,
} from "@/app/shipments/actions";

export type NegotiationCardData = {
  id: string;
  round: number;
  status: NegotiationRound["status"];
  carrierQuote: string | null;
  marketEstimate: MarketEstimate | null;
  gameParams: GameParams | null;
  decision: NegotiationDecision | null;
  euTable: EuTableRow[] | null;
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
  sent: "secondary",
  rejected: "destructive",
  superseded: "outline",
};

export function NegotiationCard({ round }: { round: NegotiationCardData }) {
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

  function approve() {
    startTransition(async () => {
      const edited = Number(rate);
      const editedRate =
        Number.isFinite(edited) && edited !== d?.proposedRate ? edited : undefined;
      const res = await approveNegotiationDecision(round.id, { editedRate });
      if (res?.error) {
        toast.error(res.error);
        return;
      }
      toast.success(
        res.action === "accept" ? "Accepted and booked" : "Counteroffer sent",
      );
      router.refresh();
    });
  }

  function reject() {
    startTransition(async () => {
      const res = await rejectNegotiationDecision(round.id);
      if (res?.error) {
        toast.error(res.error);
        return;
      }
      toast.success("Negotiation closed");
      router.refresh();
    });
  }

  return (
    <div className="rounded-md border bg-card p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">Negotiation</span>
        <Badge variant="outline">Round {round.round}</Badge>
        <Badge variant={statusBadge[round.status]}>{round.status}</Badge>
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
      {round.marketEstimate ? (
        <p className="mt-1 text-xs text-muted-foreground">
          Market evidence: {round.marketEstimate.basis}
        </p>
      ) : null}

      <Why round={round} currency={currency} />

      {isEmail && round.draftBody ? (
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
            <div className="rounded-md border-l-2 border-border bg-muted/40 p-3">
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
                {d.action === "accept" ? "Approve & book" : "Approve & send"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={reject}
                disabled={isPending}
              >
                <XIcon />
                Reject
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={reject}
              disabled={isPending}
            >
              <XIcon />
              Close negotiation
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
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-3">
            <Belief label="flexible" v={g.typeBelief.flexible} />
            <Belief label="market-aligned" v={g.typeBelief.marketAligned} />
            <Belief label="capacity-constrained" v={g.typeBelief.capacityConstrained} />
            <Param
              label="reservation"
              value={`${money(g.reservationRate.mean, currency)} ± ${Math.round(
                g.reservationRate.sd,
              )}`}
            />
            <Param label="concession" value={pct(g.concessionTendency)} />
            <Param label="service risk" value={pct(g.serviceRisk)} />
            <Param label="memory conf." value={pct(g.memoryConfidence)} />
            <Param
              label="continuation V"
              value={money(g.continuationValue, currency)}
            />
          </div>
        ) : null}

        {eu.length ? (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Option</TableHead>
                  <TableHead className="text-right">P(accept)</TableHead>
                  <TableHead className="text-right">U_S</TableHead>
                  <TableHead className="text-right">EU</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {eu.map((r, i) => {
                  const best = r.eu === Math.max(...eu.map((x) => x.eu));
                  return (
                    <TableRow key={i} className={best ? "font-medium" : undefined}>
                      <TableCell>{r.candidate}</TableCell>
                      <TableCell className="text-right">
                        {(r.acceptProb * 100).toFixed(0)}%
                      </TableCell>
                      <TableCell className="text-right">
                        {money(r.uS, currency)}
                      </TableCell>
                      <TableCell className="text-right">
                        {money(r.eu, currency)}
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

function numOrNull(s: string | null): number | null {
  if (s == null) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function money(amount: number | null, currency: string): string {
  if (amount == null) return "—";
  const symbol = currency === "GBP" ? "£" : currency === "USD" ? "$" : "";
  const value = Math.round(amount).toLocaleString();
  return symbol ? `${symbol}${value}` : `${value} ${currency}`;
}
