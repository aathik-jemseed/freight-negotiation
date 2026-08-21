"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { SendIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { contactCarriers } from "@/app/shipments/actions";
import { EXPERIMENTAL_CONDITION_LABELS } from "@/lib/negotiation/experiment";
import type { BayesianCondition } from "@/lib/negotiation/types";

export function ContactCarriersButton({
  shipmentId,
  condition,
}: {
  shipmentId: string;
  condition: BayesianCondition;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  function onClick() {
    startTransition(async () => {
      const result = await contactCarriers(shipmentId, condition);
      if ("error" in result) {
        toast.error(result.error);
        return;
      }
      toast.success(
        `Rate request sent to ${result.contacted} carrier${
          result.contacted === 1 ? "" : "s"
        }`,
      );
      router.refresh();
    });
  }

  return (
    <Button onClick={onClick} disabled={isPending}>
      <SendIcon />
      {isPending
        ? "Starting run..."
        : `Start ${EXPERIMENTAL_CONDITION_LABELS[condition]}`}
    </Button>
  );
}
