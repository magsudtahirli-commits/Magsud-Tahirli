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

const TIME_PRESETS = ['09:30:00', '10:00:00', '11:30:00', '12:00:00', '14:00:00', '15:30:00', '15:59:59'];
const STEPS: { label: string; key: string }[] = [
  { label: '5m', key: '5m' },
  { label: '15m', key: '15m' },
  { label: '1h', key: '1h' },
  { label: '1d', key: '1d' },
];

function ensureSeconds(t: string): string {
  const trimmed = (t || '09:30:00').trim();
  return /^\d{1,2}:\d{2}$/.test(trimmed) ? `${trimmed}:00` : trimmed;
}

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
      className="w-full bg-amber-500/15 border-b border-amber-500/40 text-amber-200 text-[11px] font-mono px-3 sm:px-5 py-1.5"
    >
      <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5">
          <History className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span>
            BACKTEST MODE — analyzing as of{' '}
            <strong className="text-amber-100">
              {s.date} {ensureSeconds(s.time)}
            </strong>{' '}
            ({s.timezone})
            {isFuture ? ' · Future timestamp selected' : ' · Zero look-ahead active'}
          </span>
        </span>
        <button
          type="button"
          onClick={() => timeTravelStore.set({ enabled: false })}
          className="px-2 py-0.5 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 rounded text-[10px] font-semibold text-amber-100 transition-colors cursor-pointer"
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
      className="rounded-xl border border-[#2a3347] bg-[#11151f] p-3.5 sm:p-4 text-xs font-mono text-slate-200 space-y-3 shadow-2xl"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="font-bold text-slate-100 flex items-center gap-1.5 text-[12px]">
            <History className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>Backtest / Time Travel</span>
          </div>
          <div className="text-[10.5px] text-slate-400 mt-0.5">
            Set the AI, charts, indicators, and screener to any past date and time.
          </div>
        </div>
        <label className="flex items-center gap-2 cursor-pointer select-none shrink-0 px-2 py-1 rounded bg-[#0c0e14] border border-[#232938]">
          <span className={`text-[10px] font-bold ${s.enabled ? 'text-amber-300' : 'text-slate-400'}`}>
            {s.enabled ? 'ON' : 'OFF'}
          </span>
          <input
            type="checkbox"
            aria-label="Enable Backtest Time Travel"
            data-testid="time-travel-toggle"
            className="h-3.5 w-3.5 accent-amber-500 cursor-pointer"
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

      <div className={`space-y-3 ${s.enabled ? '' : 'opacity-50 pointer-events-none'}`}>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <label className="space-y-1 block">
            <span className="text-[10px] text-slate-400 uppercase tracking-wider block">Date</span>
            <input
              type="date"
              aria-label="Backtest date"
              data-testid="time-travel-date"
              max={todayStr}
              value={s.date}
              onChange={(e) => update({ date: e.target.value })}
              className="w-full rounded bg-[#0b0e15] border border-[#232938] px-2.5 py-1.5 text-[11px] text-slate-100 focus:outline-none focus:border-amber-500/60"
            />
          </label>
          <label className="space-y-1 block">
            <span className="text-[10px] text-slate-400 uppercase tracking-wider block">Time (24h · HH:MM:SS)</span>
            <input
              type="time"
              step={1}
              aria-label="Backtest time"
              data-testid="time-travel-time"
              value={ensureSeconds(s.time)}
              onChange={(e) => update({ time: ensureSeconds(e.target.value) })}
              className="w-full rounded bg-[#0b0e15] border border-[#232938] px-2.5 py-1.5 text-[11px] text-slate-100 focus:outline-none focus:border-amber-500/60 tabular-nums"
            />
          </label>
          <label className="space-y-1 block">
            <span className="text-[10px] text-slate-400 uppercase tracking-wider block">Timezone</span>
            <select
              aria-label="Backtest timezone"
              data-testid="time-travel-tz"
              value={s.timezone}
              onChange={(e) => update({ timezone: e.target.value as MarketTimezone })}
              className="w-full rounded bg-[#0b0e15] border border-[#232938] px-2 py-1.5 text-[11px] text-slate-100 focus:outline-none focus:border-amber-500/60"
            >
              {TIMEZONES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="space-y-1">
          <span className="text-[10px] text-slate-400 uppercase tracking-wider block">Session Presets</span>
          <div className="flex flex-wrap gap-1.5">
            {TIME_PRESETS.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => update({ time: t })}
                className={`px-2 py-1 rounded text-[10.5px] border transition-colors cursor-pointer tabular-nums ${
                  ensureSeconds(s.time) === t
                    ? 'bg-amber-500 text-black font-bold border-amber-400'
                    : 'bg-[#0b0e15] border-[#232938] text-slate-300 hover:bg-[#192030]'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[10.5px]">
          <span className="text-slate-400 uppercase tracking-wider text-[10px]">Step:</span>
          {STEPS.map((st) => (
            <span
              key={st.key}
              className="inline-flex items-center rounded border border-[#232938] bg-[#0b0e15] overflow-hidden"
            >
              <button
                type="button"
                aria-label={`Step back ${st.label}`}
                className="px-2 py-1 hover:bg-[#192030] text-slate-300 cursor-pointer"
                onClick={() => step(st.key, -1)}
              >
                ◀
              </button>
              <span className="px-2 py-1 bg-[#141925] text-slate-200 border-x border-[#232938]">{st.label}</span>
              <button
                type="button"
                aria-label={`Step forward ${st.label}`}
                className="px-2 py-1 hover:bg-[#192030] text-slate-300 cursor-pointer"
                onClick={() => step(st.key, 1)}
              >
                ▶
              </button>
            </span>
          ))}
        </div>

        {futureWarning && (
          <div className="p-2 rounded bg-rose-500/15 border border-rose-500/40 text-[10.5px] text-rose-300">
            That date/time is in the future. Pick a past date and time to prevent look-ahead errors.
          </div>
        )}
      </div>

      <div className="flex items-center justify-between pt-1 border-t border-[#1f2533]">
        <button
          type="button"
          data-testid="time-travel-reset"
          className="text-[10.5px] text-slate-400 hover:text-amber-300 inline-flex items-center gap-1 cursor-pointer"
          onClick={() => {
            timeTravelStore.reset();
            onChange?.();
          }}
        >
          <RotateCcw className="w-3 h-3" />
          <span>Reset to live</span>
        </button>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="px-2.5 py-1 rounded bg-[#1b2232] hover:bg-[#252f45] border border-[#2f3b54] text-[10.5px] text-slate-100 cursor-pointer"
          >
            Done
          </button>
        )}
      </div>
    </div>
  );
}
