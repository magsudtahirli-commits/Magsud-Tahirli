import {
  NotificationDeliveryReceipt,
  WatchlistNotification,
  WatchlistSettings,
} from '../types/market';

export const COUNTRY_CODE_OPTIONS: { code: string; label: string }[] = [
  { code: '+1', label: '+1 (US / Canada)' },
  { code: '+44', label: '+44 (UK)' },
  { code: '+994', label: '+994 (Azerbaijan)' },
  { code: '+90', label: '+90 (Turkey)' },
  { code: '+49', label: '+49 (Germany)' },
  { code: '+33', label: '+33 (France)' },
  { code: '+971', label: '+971 (UAE)' },
  { code: '+91', label: '+91 (India)' },
  { code: '+61', label: '+61 (Australia)' },
  { code: '+81', label: '+81 (Japan)' },
];

export const DEFAULT_WATCHLIST_SETTINGS: WatchlistSettings = {
  countryCode: '+1',
  phoneNumber: '',
  pushTarget: '',
  soundEnabled: true,
};

export interface ResolvedPushTarget {
  kind: 'ntfy' | 'discord' | 'slack' | 'webhook';
  url: string;
  label: string;
}

export function formatE164Phone(countryCode: string, phoneNumber: string): string | null {
  const digitsOnly = phoneNumber.replace(/[^0-9]/g, '');
  if (!digitsOnly) return null;

  // If user pasted full E.164 starting with '+'
  if (phoneNumber.trim().startsWith('+') && digitsOnly.length >= 8 && digitsOnly.length <= 15) {
    return `+${digitsOnly}`;
  }

  const codeDigits = countryCode.replace(/[^0-9]/g, '') || '1';
  const combined = `${codeDigits}${digitsOnly}`;
  if (combined.length < 8 || combined.length > 15) {
    return null;
  }
  return `+${combined}`;
}

export function resolvePushTarget(rawTarget: string): ResolvedPushTarget | null {
  const trimmed = rawTarget.trim();
  if (!trimmed) return null;

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const host = parsed.hostname.toLowerCase();
      if (host === 'discord.com' || host === 'discordapp.com') {
        return { kind: 'discord', url: parsed.toString(), label: 'Discord Webhook' };
      }
      if (host === 'hooks.slack.com') {
        return { kind: 'slack', url: parsed.toString(), label: 'Slack Webhook' };
      }
      if (host === 'ntfy.sh' || host.endsWith('.ntfy.sh')) {
        return { kind: 'ntfy', url: parsed.toString(), label: `ntfy.sh${parsed.pathname}` };
      }
      return { kind: 'webhook', url: parsed.toString(), label: parsed.hostname };
    } catch {
      return null;
    }
  }

  // Treat plain text as an ntfy.sh topic slug
  const safeSlug = trimmed.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/^-+|-+$/g, '');
  if (safeSlug.length < 3) return null;
  return {
    kind: 'ntfy',
    url: `https://ntfy.sh/${safeSlug}`,
    label: `ntfy.sh/${safeSlug}`,
  };
}

export function isTwilioSmsConfigured(
  env: Record<string, string | undefined> = process.env
): boolean {
  const sid = env.TWILIO_ACCOUNT_SID?.trim();
  const token = env.TWILIO_AUTH_TOKEN?.trim();
  const from = env.TWILIO_FROM_NUMBER?.trim();
  return Boolean(sid && token && from);
}

export async function sendWatchlistNotificationChannels(
  notification: WatchlistNotification,
  settings: WatchlistSettings,
  env: Record<string, string | undefined> = process.env
): Promise<NotificationDeliveryReceipt[]> {
  const receipts: NotificationDeliveryReceipt[] = [];

  // 1. Push / Webhook channel (ntfy.sh, Discord, Slack, or custom HTTP webhook)
  const push = resolvePushTarget(settings.pushTarget || '');
  if (push) {
    try {
      let res: Response;
      const title = `${notification.symbol} -> ${notification.toSignal}`;
      const bodyText = notification.orderInstruction
        ? `${notification.message} | Order: ${notification.orderInstruction}`
        : notification.message;

      if (push.kind === 'ntfy') {
        res = await fetch(push.url, {
          method: 'POST',
          headers: {
            Title: title,
            Priority: notification.toSignal.includes('STRONG') ? 'high' : 'default',
            Tags: notification.toSignal.includes('BUY')
              ? 'chart_with_upwards_trend'
              : notification.toSignal.includes('SELL')
              ? 'chart_with_downwards_trend'
              : 'bell',
          },
          body: bodyText,
          signal: AbortSignal.timeout(8000),
        });
      } else if (push.kind === 'discord') {
        res = await fetch(push.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            content: `**${title}**\n${bodyText}`,
          }),
          signal: AbortSignal.timeout(8000),
        });
      } else if (push.kind === 'slack') {
        res = await fetch(push.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: `*${title}*\n${bodyText}`,
          }),
          signal: AbortSignal.timeout(8000),
        });
      } else {
        res = await fetch(push.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            event: 'watchlist_signal_change',
            notification,
          }),
          signal: AbortSignal.timeout(8000),
        });
      }

      if (res.ok) {
        receipts.push({
          channel: 'push',
          target: push.label,
          status: 'sent',
          detail: `Delivered (${res.status})`,
        });
      } else {
        const errText = await res.text().catch(() => '');
        receipts.push({
          channel: 'push',
          target: push.label,
          status: 'failed',
          detail: `HTTP ${res.status}${errText ? `: ${errText.slice(0, 80)}` : ''}`,
        });
      }
    } catch (err: any) {
      receipts.push({
        channel: 'push',
        target: push.label,
        status: 'failed',
        detail: err?.message || 'Push delivery failed',
      });
    }
  }

  // 2. Carrier SMS via Twilio (when phone entered & server Secrets configured)
  const e164Phone = formatE164Phone(settings.countryCode, settings.phoneNumber);
  if (e164Phone) {
    if (!isTwilioSmsConfigured(env)) {
      receipts.push({
        channel: 'sms',
        target: e164Phone,
        status: 'skipped',
        detail: 'TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_FROM_NUMBER not set in server Secrets',
      });
    } else {
      const sid = env.TWILIO_ACCOUNT_SID!.trim();
      const token = env.TWILIO_AUTH_TOKEN!.trim();
      const from = env.TWILIO_FROM_NUMBER!.trim();
      try {
        const form = new URLSearchParams({
          To: e164Phone,
          From: from,
          Body: notification.message,
        });
        const auth = Buffer.from(`${sid}:${token}`).toString('base64');
        const res = await fetch(
          `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,
          {
            method: 'POST',
            headers: {
              Authorization: `Basic ${auth}`,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: form.toString(),
            signal: AbortSignal.timeout(10000),
          }
        );
        const payload: any = await res.json().catch(() => ({}));
        if (res.ok) {
          receipts.push({
            channel: 'sms',
            target: e164Phone,
            status: 'sent',
            detail: `SMS queued (${payload.sid || res.status})`,
          });
        } else {
          receipts.push({
            channel: 'sms',
            target: e164Phone,
            status: 'failed',
            detail: payload?.message || `Twilio HTTP ${res.status}`,
          });
        }
      } catch (err: any) {
        receipts.push({
          channel: 'sms',
          target: e164Phone,
          status: 'failed',
          detail: err?.message || 'SMS request failed',
        });
      }
    }
  }

  // Always include in-app alert delivery
  receipts.push({
    channel: 'in_app',
    target: 'App Banner & Notifications Log',
    status: 'sent',
    detail: 'Recorded & broadcast',
  });

  return receipts;
}
