/** TWSE equity tick table. Price bands are in TWD. */
export function tickSize(price: number): number {
  const p = Math.abs(price);
  if (p < 10) return 0.01;
  if (p < 50) return 0.05;
  if (p < 100) return 0.1;
  if (p < 500) return 0.5;
  if (p < 1000) return 1;
  if (p < 5000) return 5;
  return 10;
}

/** Round to the nearest legal tick for the band the price is in. */
export function roundToTick(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return price;
  const unit = Math.round(tickSize(price) * 1000);
  const ticks = Math.round((price * 1000) / unit);
  return (ticks * unit) / 1000;
}
