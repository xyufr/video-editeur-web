// Lightweight status-bar toggle button for the Performance Monitor (zero heavy imports at startup).
import { Activity } from 'lucide-react';
import { useEffect, useState } from 'react';
import { t } from '../../i18n';
import { perfStore } from '../../perf/store';
import type { HealthLevel, PerfSettings } from '../../perf/types';

const HEALTH_DOT: Record<HealthLevel, string> = {
  good: 'bg-[#34d399]',
  warn: 'bg-[#fbbf24]',
  critical: 'bg-[#f87171]',
  idle: 'bg-[#94a3b8]',
  paused: 'bg-[#60a5fa]',
};

export function PerformanceStatusButton() {
  const [settings, setSettings] = useState<PerfSettings>(() => perfStore.getSettings());
  const [overall, setOverall] = useState<HealthLevel>('idle');

  useEffect(() => perfStore.subscribeSettings(setSettings), []);
  useEffect(() => {
    if (!settings.enabled && !settings.visible) {
      setOverall('idle');
      return;
    }
    return perfStore.subscribeSnapshot((s) => setOverall(s.health.overall));
  }, [settings.enabled, settings.visible]);

  const active = settings.visible;
  return (
    <button
      type="button"
      data-testid="perf-toggle-btn"
      onClick={() => perfStore.toggleOverlay()}
      title={`${t('Performance Monitor')} (${settings.shortcut === 'Mod+Shift+P' ? (navigator.platform?.includes('Mac') ? '⌘⇧P' : 'Ctrl+Shift+P') : 'Alt+Shift+P'})`}
      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors hover:bg-panel2 ${active ? 'text-accent' : 'text-muted hover:text-ink'}`}
    >
      <Activity size={12} />
      {active && <span className={`h-1.5 w-1.5 rounded-full ${HEALTH_DOT[overall]}`} />}
    </button>
  );
}
