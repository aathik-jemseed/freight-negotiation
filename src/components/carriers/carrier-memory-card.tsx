"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { updateCarrierMemory } from "@/app/carriers/actions";

export function CarrierMemoryCard({
  carrierId,
  initialMemory,
}: {
  carrierId: string;
  initialMemory: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [value, setValue] = useState(initialMemory);
  const [saved, setSaved] = useState(initialMemory);

  const dirty = value !== saved;

  function onSave() {
    startTransition(async () => {
      const result = await updateCarrierMemory(carrierId, value);
      if (result?.error) {
        toast.error(result.error);
        return;
      }
      setSaved(value);
      toast.success("Carrier memory saved");
      router.refresh();
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Carrier memory (AI)</CardTitle>
        <CardDescription>
          Profile used to pick this carrier for shipments and to inform
          negotiation. The AI updates it from replies; you can edit it directly.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Textarea
          value={value}
          onChange={(e) => setValue(e.target.value)}
          disabled={isPending}
          rows={18}
          spellCheck={false}
          className="font-mono text-sm"
          aria-label="Carrier memory"
        />
      </CardContent>
      <CardFooter className="justify-end gap-2">
        <Button
          variant="ghost"
          disabled={isPending || !dirty}
          onClick={() => setValue(saved)}
        >
          Reset
        </Button>
        <Button disabled={isPending || !dirty} onClick={onSave}>
          {isPending ? "Saving…" : "Save memory"}
        </Button>
      </CardFooter>
    </Card>
  );
}
