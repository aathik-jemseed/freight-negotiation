"use client";

import { ChevronDownIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import type { CarrierOutreach } from "@/db/schema";
import { formatDate } from "@/lib/format";

type ThreadMessage = {
  direction: "outbound" | "inbound";
  subject: string | null;
  body: string;
  createdAt: Date;
};

type CarrierEmailThreadProps = {
  messages: ThreadMessage[];
  carrierEmail: string;
  status: CarrierOutreach["status"];
};

// Collapsible per-carrier conversation: the outbound rate-request plus every
// reply, oldest-first. Messages are appended (never overwritten), so a
// back-and-forth of any length renders in full. Collapsed by default.
export function CarrierEmailThread({
  messages,
  carrierEmail,
  status,
}: CarrierEmailThreadProps) {
  const sentCount = messages.filter((m) => m.direction === "outbound").length;
  const replyCount = messages.filter((m) => m.direction === "inbound").length;

  const parts: string[] = [];
  if (sentCount) parts.push(`${sentCount} sent`);
  if (replyCount) {
    parts.push(`${replyCount} ${replyCount === 1 ? "reply" : "replies"}`);
  }
  const summary = parts.length ? `Emails · ${parts.join(" · ")}` : "Emails · no messages";

  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="group -ml-2 h-auto gap-1.5 py-1 text-xs text-muted-foreground"
        >
          <ChevronDownIcon className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />
          {summary}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-2">
        {messages.length === 0 ? (
          <div className="rounded-md border-l-2 border-border bg-muted/40 p-3">
            <p className="text-xs text-muted-foreground italic">
              No messages yet.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {messages.map((message, i) =>
              message.direction === "outbound" ? (
                <div
                  key={i}
                  className="rounded-md border-l-2 border-border bg-muted/40 p-3"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <span className="text-xs font-medium">
                      Sent to {carrierEmail}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {formatDate(message.createdAt)}
                    </span>
                  </div>
                  {message.subject ? (
                    <p className="mt-1 text-xs font-medium">{message.subject}</p>
                  ) : null}
                  <p className="mt-2 whitespace-pre-wrap text-xs text-muted-foreground">
                    {message.body}
                  </p>
                  {status === "failed" ? (
                    <p className="mt-2 text-xs text-destructive">
                      Delivery failed.
                    </p>
                  ) : null}
                </div>
              ) : (
                <div
                  key={i}
                  className="rounded-md border-l-2 border-primary/40 bg-primary/5 p-3"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <span className="text-xs font-medium">
                      Reply from {carrierEmail}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {formatDate(message.createdAt)}
                    </span>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-xs text-muted-foreground">
                    {message.body}
                  </p>
                </div>
              ),
            )}
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
