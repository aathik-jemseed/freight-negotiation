"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { Trash2Icon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Shipment } from "@/db/schema";
import { deleteShipment } from "@/app/shipments/actions";
import { formatCurrency, formatDate } from "@/lib/format";

const statusVariant: Record<
  Shipment["status"],
  "default" | "secondary" | "destructive" | "outline"
> = {
  requested: "outline",
  negotiating: "secondary",
  booked: "default",
  cancelled: "destructive",
};

export function ShipmentsTable({ shipments }: { shipments: Shipment[] }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  function onDelete(id: string) {
    startTransition(async () => {
      const result = await deleteShipment(id);
      if (result?.error) {
        toast.error(result.error);
        return;
      }
      toast.success("Shipment deleted");
      router.refresh();
    });
  }

  if (shipments.length === 0) {
    return (
      <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
        No shipment requests yet. Click{" "}
        <span className="font-medium">Request Shipment</span> to create one.
      </div>
    );
  }

  return (
    <div className="rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Origin</TableHead>
            <TableHead>Destination</TableHead>
            <TableHead>Weight</TableHead>
            <TableHead>Pickup</TableHead>
            <TableHead>Target rate</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shipments.map((shipment) => (
            <TableRow key={shipment.id}>
              <TableCell className="font-medium">
                <Link
                  href={`/shipments/${shipment.id}`}
                  className="hover:underline"
                >
                  {shipment.origin}
                </Link>
              </TableCell>
              <TableCell>{shipment.destination}</TableCell>
              <TableCell>{shipment.weightLbs.toLocaleString()} lbs</TableCell>
              <TableCell>{formatDate(shipment.pickupDate)}</TableCell>
              <TableCell>{formatCurrency(shipment.targetRate)}</TableCell>
              <TableCell>
                <Badge variant={statusVariant[shipment.status]}>
                  {shipment.status}
                </Badge>
              </TableCell>
              <TableCell className="text-right">
                <div className="flex justify-end gap-1">
                  <Button asChild variant="ghost" size="sm">
                    <Link href={`/shipments/${shipment.id}`}>View</Link>
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={isPending}
                    onClick={() => onDelete(shipment.id)}
                    aria-label="Delete shipment"
                  >
                    <Trash2Icon className="text-destructive" />
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
