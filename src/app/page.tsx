import { desc } from "drizzle-orm";

import { db } from "@/db";
import { shipments } from "@/db/schema";
import { RequestShipmentDialog } from "@/components/shipments/request-shipment-dialog";
import { ShipmentsTable } from "@/components/shipments/shipments-table";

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
        <RequestShipmentDialog />
      </div>
      <ShipmentsTable shipments={allShipments} />
    </div>
  );
}
