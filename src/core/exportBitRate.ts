// Port of SubtitleCore/ExportBitRate.swift.
export function ceiling(width: number, height: number, hdr: boolean): number {
  return Math.max(2_000_000, width * height * (hdr ? 12 : 6));
}
export function floor(width: number, height: number, hdr: boolean): number {
  return Math.max(800_000, Math.trunc(width * height * (hdr ? 1.2 : 0.6)));
}
export function stillRate(width: number, height: number, hdr: boolean): number {
  return Math.max(300_000, Math.trunc(width * height * (hdr ? 0.5 : 0.25)));
}
export function keyFrameInterval(stillPicture: boolean): number {
  return stillPicture ? 30 : 5;
}
/** Source video rate (bits/s) shown at once: the largest sum over overlapping placements. */
export function peakSourceRate(spans: { start: number; end: number; rate: number }[]): number {
  return spans.reduce((best, span) => Math.max(best, spans.filter((s) => s.start <= span.start && span.start < s.end).reduce((sum, s) => sum + s.rate, 0)), 0);
}
/** 1.5× the sources, between `floor` and `ceiling`; unknown source rates fall back to the ceiling. */
export function targetBitRate(width: number, height: number, hdr: boolean, sourceRate: number, stillPicture = false): number {
  const low = floor(width, height, hdr), high = ceiling(width, height, hdr);
  if (stillPicture) return Math.min(high, stillRate(width, height, hdr));
  if (!(sourceRate > 0)) return high;
  return Math.min(high, Math.max(low, Math.trunc(sourceRate * 1.5)));
}
