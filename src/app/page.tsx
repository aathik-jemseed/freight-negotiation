import { desc } from "drizzle-orm";
import { DownloadIcon } from "lucide-react";

import { db } from "@/db";
import { shipments } from "@/db/schema";
import { RequestShipmentDialog } from "@/components/shipments/request-shipment-dialog";
import { ShipmentsTable } from "@/components/shipments/shipments-table";
import { Button } from "@/components/ui/button";

export default async function Home() {
  const allShipments = await db
    .select()
    .from(shipments)
    .orderBy(desc(shipments.createdAt));

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Shipments</h1>
          <p className="text-sm text-muted-foreground">
            Create and track your shipment requests.
          </p>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button asChild variant="outline">
            <a href="/api/experiments/export">
              <DownloadIcon />
              Export CSV
            </a>
          </Button>
          <RequestShipmentDialog />
        </div>
      </div>
      <ShipmentsTable shipments={allShipments} />
    </div>
  );
}
