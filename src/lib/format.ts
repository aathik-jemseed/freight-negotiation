export function formatCurrency(value: string | number) {
  const amount = typeof value === "string" ? Number(value) : value;
  if (Number.isNaN(amount)) return "—";
  return amount.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });
}

export function formatDate(value: string | Date) {
  let date: Date;
  if (typeof value === "string") {
    // Treat plain YYYY-MM-DD as a local date to avoid UTC off-by-one.
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    date = match
      ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
      : new Date(value);
  } else {
    date = value;
  }
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}
