export function percentiles(samples) {
  if (!samples.length || !samples.every((value) => Number.isFinite(value) && value >= 0)) {
    throw new Error("Invalid observation samples");
  }
  const ordered = samples.toSorted((a, b) => a - b);
  const quantile = (ratio) => Number(ordered[Math.ceil(ordered.length * ratio) - 1].toFixed(3));
  return { p50: quantile(0.5), p95: quantile(0.95) };
}
