"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { PlusIcon } from "lucide-react";

import { createShipment, updateShipment } from "@/app/shipments/actions";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { Shipment } from "@/db/schema";
import {
  marketSourceValues,
  shipmentSchema,
  shipmentStatusValues,
  type ShipmentInput,
} from "@/lib/validations/shipment";

export function RequestShipmentDialog() {
  return <ShipmentFormDialog />;
}

export function ShipmentFormDialog({
  shipment,
  trigger,
}: {
  shipment?: Shipment;
  trigger?: ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [isPending, startTransition] = useTransition();
  const isEdit = Boolean(shipment);
  const caseLocked = Boolean(
    shipment &&
      (shipment.inputsFrozenAt || shipment.status !== "requested"),
  );

  const form = useForm({
    resolver: zodResolver(shipmentSchema),
    defaultValues: {
      origin: shipment?.origin ?? "",
      destination: shipment?.destination ?? "",
      weightKg: shipment?.weightKg ?? "",
      pickupDate: shipment?.pickupDate ?? "",
      requiredMaxTransitDays: shipment?.requiredMaxTransitDays ?? "",
      marketLowRate: shipment?.marketLowRate ?? "",
      marketMidpoint: shipment?.marketMidpoint ?? "",
      marketHighRate: shipment?.marketHighRate ?? "",
      marketCurrency: shipment?.marketCurrency ?? "GBP",
      marketSource: normalizeMarketSource(shipment?.marketSource),
      marketObservedAt: toUtcDateTimeInput(shipment?.marketObservedAt),
      incumbentCompanyFinalRate:
        shipment?.incumbentCompanyFinalRate ?? "",
      incumbentOutcomeNotes: shipment?.incumbentOutcomeNotes ?? "",
      status: shipment?.status ?? ("requested" as const),
    },
  });

  function onSubmit(values: ShipmentInput) {
    startTransition(async () => {
      const result = shipment
        ? await updateShipment(shipment.id, values)
        : await createShipment(values);
      if (result?.error) {
        toast.error(result.error);
        return;
      }
      toast.success(isEdit ? "Shipment updated" : "Shipment request created");
      if (!isEdit) form.reset();
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {trigger ?? (
          <Button>
            <PlusIcon />
            Request Shipment
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {isEdit ? "Edit shipment" : "Request a shipment"}
          </DialogTitle>
          <DialogDescription>
            Record the load, point-in-time market evidence, and matched incumbent
            result in one evaluation case.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="grid gap-6">
            <fieldset className="grid gap-4">
              <legend className="mb-3 text-sm font-medium">Shipment</legend>
              <div className="grid gap-4 sm:grid-cols-3">
                <FormField
                  control={form.control}
                  name="origin"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>
                        Origin <span className="text-destructive">*</span>
                      </FormLabel>
                      <FormControl>
                        <Input
                          placeholder="Shanghai, China"
                          {...field}
                          readOnly={caseLocked}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="destination"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>
                        Destination <span className="text-destructive">*</span>
                      </FormLabel>
                      <FormControl>
                        <Input
                          placeholder="Rotterdam, Netherlands"
                          {...field}
                          readOnly={caseLocked}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="weightKg"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>
                        Weight (kg) <span className="text-destructive">*</span>
                      </FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          min={1}
                          step={1}
                          placeholder="24000"
                          {...field}
                          readOnly={caseLocked}
                          value={field.value as string}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="pickupDate"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>
                        Pickup date <span className="text-destructive">*</span>
                      </FormLabel>
                      <FormControl>
                        <Input type="date" {...field} readOnly={caseLocked} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="requiredMaxTransitDays"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Maximum transit (days)</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          min={1}
                          step={1}
                          placeholder="3"
                          {...field}
                          readOnly={caseLocked}
                          value={field.value == null ? "" : String(field.value)}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <FormField
                control={form.control}
                name="status"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Status</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl>
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="Select status" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {shipmentStatusValues.map((status) => (
                          <SelectItem key={status} value={status}>
                            {status}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </fieldset>

            <fieldset className="grid gap-4 border-t pt-5">
              <legend className="pr-2 text-sm font-medium">
                Point-in-time market evidence
              </legend>
              <p className="text-sm text-muted-foreground">
                {caseLocked
                  ? "The matched shipment inputs and this snapshot are locked because carrier outreach has started."
                  : "Optional. Complete every field to use portal evidence instead of the labelled demo fallback."}
              </p>
              <div className="grid gap-4 sm:grid-cols-3">
                <FormField
                  control={form.control}
                  name="marketLowRate"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Low rate</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          min="0.01"
                          step="0.01"
                          placeholder="1200"
                          {...field}
                          readOnly={caseLocked}
                          value={field.value == null ? "" : String(field.value)}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="marketMidpoint"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Midpoint</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          min="0.01"
                          step="0.01"
                          placeholder="1240"
                          {...field}
                          readOnly={caseLocked}
                          value={field.value == null ? "" : String(field.value)}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="marketHighRate"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>High rate</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          min="0.01"
                          step="0.01"
                          placeholder="1280"
                          {...field}
                          readOnly={caseLocked}
                          value={field.value == null ? "" : String(field.value)}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-3">
                <FormField
                  control={form.control}
                  name="marketCurrency"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Currency</FormLabel>
                      <FormControl>
                        <Input
                          maxLength={3}
                          placeholder="GBP"
                          {...field}
                          readOnly={caseLocked}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="marketSource"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Portal source</FormLabel>
                      <Select
                        disabled={caseLocked}
                        onValueChange={(value) =>
                          field.onChange(value === "none" ? "" : value)
                        }
                        value={field.value || "none"}
                      >
                        <FormControl>
                          <SelectTrigger className="w-full">
                            <SelectValue placeholder="Select source" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="none">Not recorded</SelectItem>
                          {marketSourceValues.map((source) => (
                            <SelectItem key={source} value={source}>
                              {source}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="marketObservedAt"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Observed at (UTC)</FormLabel>
                      <FormControl>
                        <Input
                          type="datetime-local"
                          {...field}
                          readOnly={caseLocked}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
            </fieldset>

            <fieldset className="grid gap-4 border-t pt-5">
              <legend className="pr-2 text-sm font-medium">
                Incumbent baseline
              </legend>
              <FormField
                control={form.control}
                name="incumbentCompanyFinalRate"
                render={({ field }) => (
                  <FormItem className="sm:max-w-[calc(33.333%-0.5rem)]">
                    <FormLabel>Company final rate</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        min="0.01"
                        step="0.01"
                        placeholder="1325"
                        {...field}
                        value={field.value == null ? "" : String(field.value)}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="incumbentOutcomeNotes"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Outcome notes</FormLabel>
                    <FormControl>
                      <Textarea
                        rows={3}
                        placeholder="Optional notes on the incumbent result"
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </fieldset>

            <DialogFooter>
              <Button type="submit" disabled={isPending}>
                {isPending
                  ? "Saving..."
                  : isEdit
                    ? "Save changes"
                    : "Create request"}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

function toUtcDateTimeInput(value: Date | null | undefined): string {
  return value ? new Date(value).toISOString().slice(0, 16) : "";
}

function normalizeMarketSource(
  value: string | null | undefined,
): (typeof marketSourceValues)[number] | "" {
  return marketSourceValues.includes(
    value as (typeof marketSourceValues)[number],
  )
    ? (value as (typeof marketSourceValues)[number])
    : "";
}
