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
import { CarrierFormDialog } from "@/components/carriers/carrier-form-dialog";
import type { Carrier } from "@/db/schema";
import { deleteCarrier } from "@/app/carriers/actions";

export function CarriersTable({ carriers }: { carriers: Carrier[] }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  function onDelete(id: string) {
    startTransition(async () => {
      const result = await deleteCarrier(id);
      if (result?.error) {
        toast.error(result.error);
        return;
      }
      toast.success("Carrier deleted");
      router.refresh();
    });
  }

  if (carriers.length === 0) {
    return (
      <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
        No carriers yet. Click <span className="font-medium">Add Carrier</span>{" "}
        to create one.
      </div>
    );
  }

  return (
    <div className="rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>MC number</TableHead>
            <TableHead>Contact</TableHead>
            <TableHead>Email</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {carriers.map((carrier) => (
            <TableRow key={carrier.id}>
              <TableCell className="font-medium">
                <Link
                  href={`/carriers/${carrier.id}`}
                  className="hover:underline"
                >
                  {carrier.name}
                </Link>
              </TableCell>
              <TableCell>{carrier.mcNumber ?? "—"}</TableCell>
              <TableCell>{carrier.contactName ?? "—"}</TableCell>
              <TableCell>{carrier.email ?? "—"}</TableCell>
              <TableCell>
                <Badge
                  variant={carrier.status === "active" ? "default" : "outline"}
                >
                  {carrier.status}
                </Badge>
              </TableCell>
              <TableCell className="text-right">
                <div className="flex justify-end gap-1">
                  <Button asChild variant="ghost" size="sm">
                    <Link href={`/carriers/${carrier.id}`}>View</Link>
                  </Button>
                  <CarrierFormDialog
                    carrier={carrier}
                    trigger={
                      <Button variant="ghost" size="sm">
                        Edit
                      </Button>
                    }
                  />
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={isPending}
                    onClick={() => onDelete(carrier.id)}
                    aria-label="Delete carrier"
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
