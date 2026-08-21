"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowRightIcon, ClockAlertIcon } from "lucide-react";
import { toast } from "sonner";

import {
  closeCarrierAndMoveNext,
  markCarrierNoResponse,
} from "@/app/shipments/actions";
import { Button } from "@/components/ui/button";

export function CarrierLifecycleActions({ outreachId }: { outreachId: string }) {
  const router = useRouter();
  const [activeAction, setActiveAction] = useState<"close" | "timeout" | null>(
    null,
  );
  const [isPending, startTransition] = useTransition();

  function close(action: "close" | "timeout") {
    setActiveAction(action);
    startTransition(async () => {
      const result =
        action === "timeout"
          ? await markCarrierNoResponse(outreachId)
          : await closeCarrierAndMoveNext(outreachId);
      if (result.error) {
        toast.error(result.error);
        setActiveAction(null);
        return;
      }

      const closedState = action === "timeout" ? "Marked as no response" : "Carrier closed";
      toast.success(
        result.nextCarrierName
          ? `${closedState}. Continue with ${result.nextCarrierName}.`
          : `${closedState}. No unresolved carriers remain.`,
      );
      setActiveAction(null);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        onClick={() => close("close")}
        disabled={isPending}
      >
        <ArrowRightIcon />
        {isPending && activeAction === "close"
          ? "Closing carrier..."
          : "Close & move next"}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => close("timeout")}
        disabled={isPending}
      >
        <ClockAlertIcon />
        {isPending && activeAction === "timeout"
          ? "Marking no response..."
          : "Mark no response"}
      </Button>
    </div>
  );
}
