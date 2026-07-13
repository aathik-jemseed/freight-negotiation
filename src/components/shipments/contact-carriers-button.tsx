"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { SendIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { contactCarriers } from "@/app/shipments/actions";

export function ContactCarriersButton({ shipmentId }: { shipmentId: string }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  function onClick() {
    startTransition(async () => {
      const result = await contactCarriers(shipmentId);
      if (result?.error) {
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
      {isPending ? "Contacting carriers..." : "Contact carriers"}
    </Button>
  );
}
