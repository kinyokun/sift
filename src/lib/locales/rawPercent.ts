// The sensor reports percentages, so 1.2 already means 1.2%. Keep the extra
// decimal for tiny highlights, but show exact zero on a channel as 0.0%.
export function rawPercentFormatter(localize: (digits: string) => string) {
  return (pct: number, field: "channel" | "clipped" | "crushed" = "channel") => {
    const fine = pct < 0.1 && (field === "clipped" || (field === "channel" && pct > 0));
    return localize(pct.toFixed(fine ? 2 : 1));
  };
}

export const rawPercent = rawPercentFormatter((digits) => `${digits}%`);
