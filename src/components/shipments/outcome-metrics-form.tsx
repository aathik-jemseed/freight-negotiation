"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { updateExperimentalOutcomeMetrics } from "@/app/shipments/experiment-actions";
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

export function OutcomeMetricsForm({
  runId,
  isIncumbent,
  initialOpeningRate,
  initialRounds,
  initialElapsedMinutes,
  initialDays,
  initialOnTime,
  initialCancelled,
  initialClaimOrFailure,
  initialUnexpectedSurcharge,
  initialServiceNotes,
}: {
  runId: string;
  isIncumbent: boolean;
  initialOpeningRate: number | null;
  initialRounds: number | null;
  initialElapsedMinutes: number | null;
  initialDays: number | null;
  initialOnTime: boolean | null;
  initialCancelled: boolean | null;
  initialClaimOrFailure: boolean | null;
  initialUnexpectedSurcharge: number | null;
  initialServiceNotes: string | null;
}) {
  const router = useRouter();
  const [openingRate, setOpeningRate] = useState(
    initialOpeningRate == null ? "" : String(initialOpeningRate),
  );
  const [rounds, setRounds] = useState(
    initialRounds == null ? "" : String(initialRounds),
  );
  const [elapsedMinutes, setElapsedMinutes] = useState(
    initialElapsedMinutes == null ? "" : String(initialElapsedMinutes),
  );
  const [days, setDays] = useState(initialDays == null ? "" : String(initialDays));
  const [onTime, setOnTime] = useState(
    initialOnTime == null ? "unknown" : initialOnTime ? "yes" : "no",
  );
  const [cancelled, setCancelled] = useState(initialCancelled ?? false);
  const [claimOrFailure, setClaimOrFailure] = useState(
    initialClaimOrFailure ?? false,
  );
  const [unexpectedSurcharge, setUnexpectedSurcharge] = useState(
    initialUnexpectedSurcharge == null ? "" : String(initialUnexpectedSurcharge),
  );
  const [serviceNotes, setServiceNotes] = useState(initialServiceNotes ?? "");
  const [isPending, startTransition] = useTransition();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const deliveryDurationDays = days === "" ? null : Number(days);
    const parsedOpeningRate = openingRate === "" ? null : Number(openingRate);
    const parsedRounds = rounds === "" ? null : Number(rounds);
    const parsedElapsedMinutes =
      elapsedMinutes === "" ? null : Number(elapsedMinutes);
    const parsedUnexpectedSurcharge =
      unexpectedSurcharge === "" ? null : Number(unexpectedSurcharge);
    if (
      deliveryDurationDays != null &&
      (!Number.isInteger(deliveryDurationDays) || deliveryDurationDays <= 0)
    ) {
      toast.error("Enter a whole number of delivery days");
      return;
    }
    if (
      parsedUnexpectedSurcharge != null &&
      (!Number.isFinite(parsedUnexpectedSurcharge) ||
        parsedUnexpectedSurcharge < 0)
    ) {
      toast.error("Enter a valid unexpected surcharge amount");
      return;
    }
    if (
      isIncumbent &&
      ((parsedOpeningRate != null && parsedOpeningRate <= 0) ||
        (parsedRounds != null &&
          (!Number.isInteger(parsedRounds) || parsedRounds < 0)) ||
        (parsedElapsedMinutes != null && parsedElapsedMinutes < 0))
    ) {
      toast.error("Enter valid incumbent outcome measures");
      return;
    }

    startTransition(async () => {
      const result = await updateExperimentalOutcomeMetrics(runId, {
        deliveryDurationDays,
        deliveryOnTime: onTime === "unknown" ? null : onTime === "yes",
        serviceCancelled: cancelled,
        claimOrServiceFailure: claimOrFailure,
        unexpectedSurchargeAmount: parsedUnexpectedSurcharge,
        serviceOutcomeNotes: serviceNotes.trim() || null,
        ...(isIncumbent
          ? {
              openingRate: parsedOpeningRate,
              rounds: parsedRounds,
              elapsedMinutes: parsedElapsedMinutes,
            }
          : {}),
      });
      if ("error" in result) {
        toast.error(result.error);
        return;
      }
      toast.success("Service outcome saved");
      router.refresh();
    });
  }

  return (
    <form
      onSubmit={submit}
      className="grid gap-3 rounded-md bg-muted/35 p-3"
    >
      <div className="flex flex-wrap items-end gap-2">
        {isIncumbent ? (
          <>
          <MetricInput
            id={`${runId}-opening`}
            label="Opening rate"
            min="0.01"
            step="0.01"
            value={openingRate}
            onChange={setOpeningRate}
            disabled={isPending}
          />
          <MetricInput
            id={`${runId}-rounds`}
            label="Rounds"
            min="0"
            step="1"
            value={rounds}
            onChange={setRounds}
            disabled={isPending}
          />
          <MetricInput
            id={`${runId}-elapsed`}
            label="Elapsed (minutes)"
            min="0"
            step="0.1"
            value={elapsedMinutes}
            onChange={setElapsedMinutes}
            disabled={isPending}
          />
          </>
        ) : null}
        <div className="grid gap-1">
          <Label htmlFor={`${runId}-delivery`} className="text-xs">
            Actual delivery duration (days)
          </Label>
          <Input
            id={`${runId}-delivery`}
            type="number"
            min="1"
            step="1"
            value={days}
            onChange={(event) => setDays(event.target.value)}
            className="h-8 w-48"
            disabled={isPending}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor={`${runId}-on-time`} className="text-xs">
            On-time status
          </Label>
          <Select value={onTime} onValueChange={setOnTime} disabled={isPending}>
            <SelectTrigger id={`${runId}-on-time`} size="sm" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="unknown">Unknown</SelectItem>
              <SelectItem value="yes">On time</SelectItem>
              <SelectItem value="no">Late</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1">
          <Label htmlFor={`${runId}-surcharge`} className="text-xs">
            Unexpected surcharge
          </Label>
          <Input
            id={`${runId}-surcharge`}
            type="number"
            min="0"
            step="0.01"
            value={unexpectedSurcharge}
            onChange={(event) => setUnexpectedSurcharge(event.target.value)}
            className="h-8 w-40"
            disabled={isPending}
          />
        </div>
      </div>
      <div className="flex flex-wrap gap-4">
        <ServiceCheckbox
          id={`${runId}-cancelled`}
          label="Cancelled after booking"
          checked={cancelled}
          onChange={setCancelled}
          disabled={isPending}
        />
        <ServiceCheckbox
          id={`${runId}-claim`}
          label="Claim or service failure"
          checked={claimOrFailure}
          onChange={setClaimOrFailure}
          disabled={isPending}
        />
      </div>
      <div className="grid gap-1">
        <Label htmlFor={`${runId}-service-notes`} className="text-xs">
          Service notes (optional)
        </Label>
        <Textarea
          id={`${runId}-service-notes`}
          value={serviceNotes}
          onChange={(event) => setServiceNotes(event.target.value)}
          maxLength={2000}
          rows={2}
          disabled={isPending}
        />
      </div>
      <Button
        type="submit"
        size="sm"
        variant="outline"
        className="w-fit"
        disabled={isPending}
      >
        {isPending ? "Saving..." : "Save service outcome"}
      </Button>
    </form>
  );
}

function ServiceCheckbox({
  id,
  label,
  checked,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled: boolean;
}) {
  return (
    <label htmlFor={id} className="flex items-center gap-2 text-xs font-medium">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        disabled={disabled}
        className="size-4 accent-primary"
      />
      {label}
    </label>
  );
}

function MetricInput({
  id,
  label,
  min,
  step,
  value,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  min: string;
  step: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  return (
    <div className="grid gap-1">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      <Input
        id={id}
        type="number"
        min={min}
        step={step}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-8 w-32"
        disabled={disabled}
      />
    </div>
  );
}
