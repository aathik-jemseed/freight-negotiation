"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Trash2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { CarrierFormDialog } from "@/components/carriers/carrier-form-dialog";
import { deleteCarrier } from "@/app/carriers/actions";
import type { Carrier } from "@/db/schema";

export function CarrierDetailActions({ carrier }: { carrier: Carrier }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  function onDelete() {
    startTransition(async () => {
      const result = await deleteCarrier(carrier.id);
      if (result?.error) {
        toast.error(result.error);
        return;
      }
      toast.success("Carrier deleted");
      router.push("/carriers");
    });
  }

  return (
    <div className="flex gap-2">
      <CarrierFormDialog
        carrier={carrier}
        trigger={<Button variant="outline">Edit</Button>}
      />
      <Button variant="destructive" disabled={isPending} onClick={onDelete}>
        <Trash2Icon />
        Delete
      </Button>
    </div>
  );
}
