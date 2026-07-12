import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { ArrowLeftIcon } from "lucide-react";

import { db } from "@/db";
import { shipments } from "@/db/schema";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { formatCurrency, formatDate } from "@/lib/format";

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

export default async function ShipmentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();

  const [shipment] = await db
    .select()
    .from(shipments)
    .where(eq(shipments.id, id))
    .limit(1);

  if (!shipment) notFound();

  return (
    <div className="space-y-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <Link href="/">
          <ArrowLeftIcon />
          Back to shipments
        </Link>
      </Button>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-3">
            {shipment.origin} → {shipment.destination}
            <Badge variant="outline">{shipment.status}</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <Field label="Origin" value={shipment.origin} />
            <Field label="Destination" value={shipment.destination} />
            <Field
              label="Weight"
              value={`${shipment.weightLbs.toLocaleString()} lbs`}
            />
            <Field label="Pickup date" value={formatDate(shipment.pickupDate)} />
            <Field
              label="Target rate"
              value={formatCurrency(shipment.targetRate)}
            />
            <Field label="Status" value={shipment.status} />
            <Field label="Created" value={formatDate(shipment.createdAt)} />
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}
