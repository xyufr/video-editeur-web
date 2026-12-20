// Lightweight Canvas 2D real-time performance charts backed by the fixed-capacity PerfRingBuffer.
// Zero third-party charting dependencies; stops all drawing when hidden or collapsed.
import { useEffect, useRef } from 'react';
import { t } from '../../i18n';
import { perfMonitor } from '../../perf/monitor';
import type { SeriesKey } from '../../perf/ringBuffer';
import type { PerfSnapshot, TimeWindowSec } from '../../perf/types';

interface ChartSpec {
  key: SeriesKey;
  title: string;
  unit: string;
  color: string;
  fillTop: string;
  fillBottom: string;
  minMax?: [number, number];
  threshold?: number;
  thresholdLabel?: string;
  decimals?: number;
}

function MetricChart({ spec, windowSec, snapshot }: { spec: ChartSpec; windowSec: TimeWindowSec; snapshot: PerfSnapshot }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const now = snapshot.timestamp;
  const stats = perfMonitor.history.stats(spec.key, windowSec, now);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const w = canvas.clientWidth || 280;
    const h = canvas.clientHeight || 58;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Background
    ctx.fillStyle = 'rgba(10, 13, 19, 0.92)';
    ctx.fillRect(0, 0, w, h);

    // Subtle horizontal grid lines
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 3; i++) {
      const y = Math.round((h * i) / 4) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Collect finite points inside window
    const cutoff = now - windowSec * 1000;
    const span = Math.max(1000, windowSec * 1000);
    const yMin = spec.minMax ? spec.minMax[0] : 0;
    let yMax = spec.minMax ? spec.minMax[1] : Math.max(1, (stats.max ?? 1) * 1.2);
    if (spec.threshold !== undefined && spec.threshold * 1.15 > yMax) {
      yMax = spec.threshold * 1.15;
    }
    if (yMax <= yMin) yMax = yMin + 1;

    const toY = (v: number) => {
      const clamped = Math.max(yMin, Math.min(yMax, v));
      return h - 4 - ((clamped - yMin) / (yMax - yMin)) * (h - 8);
    };

    // Threshold reference line
    if (spec.threshold !== undefined && spec.threshold >= yMin && spec.threshold <= yMax) {
      const ty = Math.round(toY(spec.threshold)) + 0.5;
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(255, 200, 87, 0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, ty);
      ctx.lineTo(w, ty);
      ctx.stroke();
      ctx.restore();
    }

    // Plot curve
    let firstX = -1;
    let lastX = -1;
    let pts = 0;
    ctx.beginPath();
    perfMonitor.history.forEachInWindow(windowSec, now, (ts, idx) => {
      const v = perfMonitor.history.valueAt(spec.key, idx);
      if (!Number.isFinite(v)) return;
      const x = ((ts - cutoff) / span) * w;
      const y = toY(v);
      if (pts === 0) {
        ctx.moveTo(x, y);
        firstX = x;
      } else {
        ctx.lineTo(x, y);
      }
      lastX = x;
      pts++;
    });

    if (pts >= 2) {
      ctx.strokeStyle = spec.color;
      ctx.lineWidth = 1.5;
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Gradient fill under line
      ctx.lineTo(lastX, h);
      ctx.lineTo(firstX, h);
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, spec.fillTop);
      grad.addColorStop(1, spec.fillBottom);
      ctx.fillStyle = grad;
      ctx.fill();
    } else if (pts === 1) {
      ctx.fillStyle = spec.color;
      ctx.beginPath();
      ctx.arc(lastX, toY(stats.current ?? 0), 2.5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = 'rgba(164, 173, 188, 0.45)';
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('N/A', w / 2, h / 2);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- redraw whenever snapshot timestamp or window changes
  }, [spec.key, spec.threshold, windowSec, now]);

  const dec = spec.decimals ?? 1;
  const fmt = (v: number | null) => (v === null ? 'N/A' : v.toFixed(dec));

  return (
    <div className="rounded-lg border border-white/10 bg-[#0d1017]/90 p-2">
      <div className="mb-1 flex items-baseline justify-between gap-2 text-[10px]">
        <span className="font-medium text-[#d7deea]">{spec.title}</span>
        <span className="font-mono tabular-nums" style={{ color: spec.color }}>
          {fmt(stats.current)}{stats.current !== null ? ` ${spec.unit}` : ''}
        </span>
      </div>
      <canvas ref={canvasRef} className="block h-[54px] w-full rounded" />
      <div className="mt-1 flex items-center justify-between font-mono text-[9.5px] tabular-nums text-[#8e99ab]">
        <span>min {fmt(stats.min)}</span>
        <span>avg {fmt(stats.avg)}</span>
        <span>p95 {fmt(stats.p95)}</span>
        <span>max {fmt(stats.max)}</span>
      </div>
    </div>
  );
}

export function PerformanceGraphs({ snapshot, windowSec }: { snapshot: PerfSnapshot; windowSec: TimeWindowSec }) {
  const budget = snapshot.rendering.frameBudgetMs;
  const targetFps = snapshot.rendering.targetFps;

  const charts: ChartSpec[] = [
    {
      key: 'contentFps',
      title: t('Preview FPS'),
      unit: 'fps',
      color: '#3ee0a8',
      fillTop: 'rgba(62, 224, 168, 0.24)',
      fillBottom: 'rgba(62, 224, 168, 0.01)',
      minMax: [0, Math.max(60, Math.ceil(targetFps * 1.15))],
      threshold: targetFps,
      decimals: 1,
    },
    {
      key: 'frameTimeMs',
      title: t('Frame Time'),
      unit: 'ms',
      color: '#5ca9ff',
      fillTop: 'rgba(92, 169, 255, 0.24)',
      fillBottom: 'rgba(92, 169, 255, 0.01)',
      threshold: budget,
      decimals: 2,
    },
    {
      key: snapshot.memory.jsHeapUsedBytes !== null ? 'jsHeapMB' : 'gpuEstMB',
      title: snapshot.memory.jsHeapUsedBytes !== null ? t('JS Heap Memory') : t('Est. GPU Memory'),
      unit: 'MB',
      color: '#b48bff',
      fillTop: 'rgba(180, 139, 255, 0.24)',
      fillBottom: 'rgba(180, 139, 255, 0.01)',
      decimals: 1,
    },
    {
      key: 'decodeTimeMs',
      title: t('Decode Time'),
      unit: 'ms',
      color: '#ff9d4d',
      fillTop: 'rgba(255, 157, 77, 0.24)',
      fillBottom: 'rgba(255, 157, 77, 0.01)',
      threshold: budget * 0.75,
      decimals: 2,
    },
    {
      key: 'gpuTimeMs',
      title: t('GPU Composite Time'),
      unit: 'ms',
      color: '#3ad6e8',
      fillTop: 'rgba(58, 214, 232, 0.24)',
      fillBottom: 'rgba(58, 214, 232, 0.01)',
      threshold: budget * 0.7,
      decimals: 2,
    },
  ];

  if (snapshot.export.active) {
    charts.push({
      key: 'encodeFps',
      title: t('Encode FPS'),
      unit: 'fps',
      color: '#53e3ce',
      fillTop: 'rgba(83, 227, 206, 0.24)',
      fillBottom: 'rgba(83, 227, 206, 0.01)',
      decimals: 1,
    });
  }

  return (
    <div className="flex flex-col gap-1.5" data-testid="perf-graphs">
      {charts.map((spec) => (
        <MetricChart key={spec.key} spec={spec} windowSec={windowSec} snapshot={snapshot} />
      ))}
    </div>
  );
}
