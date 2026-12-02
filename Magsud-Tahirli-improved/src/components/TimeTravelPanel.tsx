import React, { useSyncExternalStore } from 'react';
import {
  timeTravelStore,
  getAsOfMs,
  epochMsToZoned,
  zonedToEpochMs,
  INTERVAL_MS,
  type MarketTimezone,
} from '../engine/timeTravel';
import { History, RotateCcw } from 'lucide-react';

const TIMEZONES: { value: MarketTimezone; label: string }[] = [
  { value: 'America/New_York', label: 'New York (ET)' },
  { value: 'America/Chicago', label: 'Chicago (CT)' },
  { value: 'America/Los_Angeles', label: 'Los Angeles (PT)' },
  { value: 'Europe/London', label: 'London (GMT/BST)' },
  { value: 'Asia/Tokyo', label: 'Tokyo (JST)' },
  { value: 'UTC', label: 'UTC' },
];

const TIME_PRESETS = ['09:30', '10:00', '11:30', '12:00', '14:00', '15:30', '15:59'];
const STEPS: { label: string; key: string }[] = [
  { label: '5m', key: '5m' },
  { label: '15m', key: '15m' },
  { label: '1h', key: '1h' },
  { label: '1d', key: '1d' },
];

export function useTimeTravel() {
  return useSyncExternalStore(timeTravelStore.subscribe, timeTravelStore.getSnapshot);
}

/** Skip Sat/Sun when stepping by whole days. */
function nextTradingMs(ms: number, dir: 1 | -1, tz: string): number {
  let t = ms + dir * INTERVAL_MS['1d'];
  for (let i = 0; i < 4; i++) {
    const { date } = epochMsToZoned(t, tz);
    const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (dow !== 0 && dow !== 6) break;
    t += dir * INTERVAL_MS['1d'];
  }
  return t;
}

export function TimeTravelBanner() {
  const s = useTimeTravel();
  const asOf = getAsOfMs(s);
  if (asOf == null) return null;
  const isFuture = asOf > Date.now();
  return (
    <div
      data-testid="time-travel-banner"
      className="w-full bg-amber-500/12 border-b border-amber-400/25 text-amber-200 text-xs px-4 sm:px-6 lg:px-8 py-2"
    >
      <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2">
          <History className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span>
            Backtest Mode — analyzing as of{' '}
            <strong className="text-amber-100 font-mono tabular-nums">
              {s.date} {s.time}
            </strong>{' '}
            <span className="text-amber-200/80">({s.timezone})</span>
            <span className="text-amber-200/70">
              {isFuture ? ' · Future timestamp selected' : ' · Zero look-ahead active'}
            </span>
          </span>
        </span>
        <button
          type="button"
          onClick={() => timeTravelStore.set({ enabled: false })}
          className="px-2.5 py-1 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/35 rounded-md text-xs font-medium text-amber-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          Back to live
        </button>
      </div>
    </div>
  );
}

export default function TimeTravelPanel({
  onChange,
  onClose,
}: {
  onChange?: () => void;
  onClose?: () => void;
}) {
  const s = useTimeTravel();
  const todayStr = epochMsToZoned(Date.now(), s.timezone).date;

  const update = (patch: Parameters<typeof timeTravelStore.set>[0]) => {
    timeTravelStore.set(patch);
    onChange?.();
  };

  const step = (key: string, dir: 1 | -1) => {
    const cur = getAsOfMs(s) ?? Date.now();
    const next = key === '1d' ? nextTradingMs(cur, dir, s.timezone) : cur + dir * INTERVAL_MS[key];
    const capped = Math.min(next, Date.now());
    const z = epochMsToZoned(capped, s.timezone);
    update({ enabled: true, date: z.date, time: z.time });
  };

  const futureWarning =
    s.enabled && Boolean(s.date) && Boolean(s.time) && zonedToEpochMs(s.date, s.time, s.timezone) > Date.now();

  return (
    <div
      data-testid="time-travel-panel"
      className="rounded-xl border border-white/[0.1] bg-[#0d1118] p-4 sm:p-5 text-xs text-slate-200 space-y-4 shadow-2xl"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="font-semibold text-white flex items-center gap-2 text-sm">
            <History className="w-4 h-4 text-amber-400 shrink-0" />
            <span>Backtest Time Travel</span>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            Set charts, indicators, and screeners to any past date and time without look-ahead bias.
          </p>
        </div>
        <label className="flex items-center gap-2.5 cursor-pointer select-none shrink-0 px-3 py-1.5 rounded-lg bg-[#080b10] border border-white/[0.08]">
          <span className={`text-xs font-semibold ${s.enabled ? 'text-amber-300' : 'text-slate-400'}`}>
            {s.enabled ? 'Active' : 'Live'}
          </span>
          <input
            type="checkbox"
            aria-label="Enable Backtest Time Travel"
            data-testid="time-travel-toggle"
            className="h-4 w-4 accent-amber-500 cursor-pointer"
            checked={s.enabled}
            onChange={(e) => {
              const enabled = e.target.checked;
              if (enabled && !s.date) {
                const yesterday = epochMsToZoned(Date.now() - 86_400_000, s.timezone).date;
                update({ enabled, date: yesterday });
              } else {
                update({ enabled });
              }
            }}
          />
        </label>
      </div>

      <div className={`space-y-4 ${s.enabled ? '' : 'opacity-45 pointer-events-none'}`}>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label className="space-y-1.5 block">
            <span className="text-xs font-medium text-slate-400 block">Date</span>
            <input
              type="date"
              aria-label="Backtest date"
              data-testid="time-travel-date"
              max={todayStr}
              value={s.date}
              onChange={(e) => update({ date: e.target.value })}
              className="w-full h-9 rounded-lg bg-[#080b10] border border-white/[0.08] px-3 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-amber-400/50"
            />
          </label>
          <label className="space-y-1.5 block">
            <span className="text-xs font-medium text-slate-400 block">Time (24h)</span>
            <input
              type="time"
              aria-label="Backtest time"
              data-testid="time-travel-time"
              value={s.time}
              onChange={(e) => update({ time: e.target.value })}
              className="w-full h-9 rounded-lg bg-[#080b10] border border-white/[0.08] px-3 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-amber-400/50"
            />
          </label>
          <label className="space-y-1.5 block">
            <span className="text-xs font-medium text-slate-400 block">Timezone</span>
            <select
              aria-label="Backtest timezone"
              data-testid="time-travel-tz"
              value={s.timezone}
              onChange={(e) => update({ timezone: e.target.value as MarketTimezone })}
              className="w-full h-9 rounded-lg bg-[#080b10] border border-white/[0.08] px-3 text-xs text-slate-100 focus:outline-none focus:border-amber-400/50"
            >
              {TIMEZONES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1.5">
            <span className="text-xs font-medium text-slate-400 block">Session Presets</span>
            <div className="flex flex-wrap gap-1.5">
              {TIME_PRESETS.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => update({ time: t })}
                  className={`px-2.5 py-1 rounded-md text-xs font-mono tabular-nums border transition-colors cursor-pointer ${
                    s.time === t
                      ? 'bg-amber-500 text-slate-950 font-semibold border-amber-400'
                      : 'bg-[#080b10] border-white/[0.08] text-slate-300 hover:bg-white/[0.05]'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="text-xs font-medium text-slate-400 block">Step Window</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {STEPS.map((st) => (
                <span
                  key={st.key}
                  className="inline-flex items-center rounded-md border border-white/[0.08] bg-[#080b10] overflow-hidden"
                >
                  <button
                    type="button"
                    aria-label={`Step back ${st.label}`}
                    className="px-2 py-1 hover:bg-white/[0.06] text-slate-300 cursor-pointer transition-colors"
                    onClick={() => step(st.key, -1)}
                  >
                    ‹
                  </button>
                  <span className="px-2 py-1 bg-white/[0.03] text-slate-200 font-mono text-[11px] border-x border-white/[0.06]">
                    {st.label}
                  </span>
                  <button
                    type="button"
                    aria-label={`Step forward ${st.label}`}
                    className="px-2 py-1 hover:bg-white/[0.06] text-slate-300 cursor-pointer transition-colors"
                    onClick={() => step(st.key, 1)}
                  >
                    ›
                  </button>
                </span>
              ))}
            </div>
          </div>
        </div>

        {futureWarning && (
          <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-400/25 text-xs text-rose-300">
            That date and time is in the future. Pick a past date and time to prevent look-ahead bias.
          </div>
        )}
      </div>

      <div className="flex items-center justify-between pt-3 border-t border-white/[0.06]">
        <button
          type="button"
          data-testid="time-travel-reset"
          className="text-xs text-slate-400 hover:text-amber-300 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          onClick={() => {
            timeTravelStore.reset();
            onChange?.();
          }}
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Reset to live</span>
        </button>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.08] text-xs font-medium text-slate-100 transition-colors cursor-pointer"
          >
            Done
          </button>
        )}
      </div>
    </div>
  );
}
