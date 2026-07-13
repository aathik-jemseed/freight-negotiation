import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { ArrowLeftIcon } from "lucide-react";

import { db } from "@/db";
import { carriers } from "@/db/schema";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { CarrierDetailActions } from "@/components/carriers/carrier-detail-actions";
import { CarrierMemoryCard } from "@/components/carriers/carrier-memory-card";
import { getCarrierMemory, CARRIER_MEMORY_TEMPLATE } from "@/lib/carrier-memory";
import { formatDate } from "@/lib/format";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium">{value}</dd>
    </div>
  );
}

export default async function CarrierDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();

  const [carrier] = await db
    .select()
    .from(carriers)
    .where(eq(carriers.id, id))
    .limit(1);

  if (!carrier) notFound();

  // Working memory lives on the Mastra server; degrade gracefully (offer the
  // blank template) if it's unreachable so the carrier page still renders.
  let initialMemory = CARRIER_MEMORY_TEMPLATE;
  try {
    const memory = await getCarrierMemory(id);
    initialMemory = memory.workingMemory ?? memory.template;
  } catch {
    // Mastra server unavailable — fall back to the template.
  }

  return (
    <div className="space-y-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <Link href="/carriers">
          <ArrowLeftIcon />
          Back to carriers
        </Link>
      </Button>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <CardTitle className="flex items-center gap-3">
            {carrier.name}
            <Badge variant={carrier.status === "active" ? "default" : "outline"}>
              {carrier.status}
            </Badge>
          </CardTitle>
          <CarrierDetailActions carrier={carrier} />
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <Field label="MC number" value={carrier.mcNumber ?? "—"} />
            <Field label="Contact name" value={carrier.contactName ?? "—"} />
            <Field label="Email" value={carrier.email ?? "—"} />
            <Field label="Phone" value={carrier.phone ?? "—"} />
            <Field label="Status" value={carrier.status} />
            <Field label="Created" value={formatDate(carrier.createdAt)} />
          </dl>
        </CardContent>
      </Card>

      <CarrierMemoryCard carrierId={carrier.id} initialMemory={initialMemory} />
    </div>
  );
}
