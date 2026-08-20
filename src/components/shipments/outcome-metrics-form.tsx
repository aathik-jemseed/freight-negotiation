"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { updateExperimentalOutcomeMetrics } from "@/app/shipments/experiment-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function OutcomeMetricsForm({
  runId,
  isIncumbent,
  initialOpeningRate,
  initialRounds,
  initialElapsedMinutes,
  initialDays,
}: {
  runId: string;
  isIncumbent: boolean;
  initialOpeningRate: number | null;
  initialRounds: number | null;
  initialElapsedMinutes: number | null;
  initialDays: number | null;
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
  const [isPending, startTransition] = useTransition();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const deliveryDurationDays = days === "" ? null : Number(days);
    const parsedOpeningRate = openingRate === "" ? null : Number(openingRate);
    const parsedRounds = rounds === "" ? null : Number(rounds);
    const parsedElapsedMinutes =
      elapsedMinutes === "" ? null : Number(elapsedMinutes);
    if (
      deliveryDurationDays != null &&
      (!Number.isInteger(deliveryDurationDays) || deliveryDurationDays <= 0)
    ) {
      toast.error("Enter a whole number of delivery days");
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
      toast.success("Outcome measures saved");
      router.refresh();
    });
  }

  return (
    <form
      onSubmit={submit}
      className="flex flex-wrap items-end gap-2 rounded-md bg-muted/35 p-3"
    >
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
          Delivery duration (days)
        </Label>
        <Input
          id={`${runId}-delivery`}
          type="number"
          min="1"
          step="1"
          value={days}
          onChange={(event) => setDays(event.target.value)}
          className="h-8 w-32"
          disabled={isPending}
        />
      </div>
      <Button type="submit" size="sm" variant="outline" disabled={isPending}>
        {isPending ? "Saving..." : "Save measures"}
      </Button>
    </form>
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
