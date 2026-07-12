import { desc } from "drizzle-orm";

import { db } from "@/db";
import { carriers } from "@/db/schema";
import { CarrierFormDialog } from "@/components/carriers/carrier-form-dialog";
import { CarriersTable } from "@/components/carriers/carriers-table";

export default async function CarriersPage() {
  const allCarriers = await db
    .select()
    .from(carriers)
    .orderBy(desc(carriers.createdAt));

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Carriers</h1>
          <p className="text-sm text-muted-foreground">
            Manage the carriers in your network.
          </p>
        </div>
        <CarrierFormDialog />
      </div>
      <CarriersTable carriers={allCarriers} />
    </div>
  );
}
