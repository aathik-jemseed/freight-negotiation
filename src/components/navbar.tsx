"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ShipIcon } from "lucide-react";

import { cn } from "@/lib/utils";

const links = [
  {
    href: "/",
    label: "Shipments",
    match: (p: string) => p === "/" || p.startsWith("/shipments"),
  },
  {
    href: "/carriers",
    label: "Carriers",
    match: (p: string) => p.startsWith("/carriers"),
  },
  {
    href: "/evaluation",
    label: "Evaluation",
    match: (p: string) => p.startsWith("/evaluation"),
  },
  {
    href: "/settings",
    label: "Settings",
    match: (p: string) => p.startsWith("/settings"),
  },
];

export function Navbar() {
  const pathname = usePathname();

  return (
    <header className="border-b bg-background">
      <div className="mx-auto flex h-14 max-w-5xl items-center gap-2 px-4 sm:gap-6">
        <Link href="/" className="flex items-center gap-2 font-semibold">
          <ShipIcon className="size-5 text-primary" />
          <span className="hidden sm:inline">Freight Negotiation AI</span>
        </Link>
        <nav className="flex items-center gap-1">
          {links.map((link) => {
            const active = link.match(pathname);
            return (
              <Link
                key={link.href}
                href={link.href}
                className={cn(
                  "rounded-md px-2 py-1.5 text-sm font-medium transition-colors sm:px-3",
                  active
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {link.label}
              </Link>
            );
          })}
        </nav>
      </div>
    </header>
  );
}
