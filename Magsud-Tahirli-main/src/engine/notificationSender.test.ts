import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  formatE164Phone,
  isTwilioSmsConfigured,
  resolvePushTarget,
  sendWatchlistNotificationChannels,
} from './notificationSender';
import { buildTestWatchlistNotification } from './watchlistLogic';

test('formatE164Phone combines country code and local digits or respects explicit + prefix', () => {
  assert.equal(formatE164Phone('+1', '(437) 451-3634'), '+14374513634');
  assert.equal(formatE164Phone('+994', '50 123 45 67'), '+994501234567');
  assert.equal(formatE164Phone('+1', '+447700900123'), '+447700900123');
  assert.equal(formatE164Phone('+1', '123'), null);
  assert.equal(formatE164Phone('+1', ''), null);
});

test('resolvePushTarget normalizes plain topics to ntfy.sh and detects Discord/Slack/ntfy URLs', () => {
  assert.deepEqual(resolvePushTarget('maqsud-alerts-99'), {
    kind: 'ntfy',
    url: 'https://ntfy.sh/maqsud-alerts-99',
    label: 'ntfy.sh/maqsud-alerts-99',
  });
  assert.equal(resolvePushTarget('https://ntfy.sh/my-topic')?.kind, 'ntfy');
  assert.equal(resolvePushTarget('https://discord.com/api/webhooks/123/abc')?.kind, 'discord');
  assert.equal(resolvePushTarget('https://hooks.slack.com/services/T00/B00/XXX')?.kind, 'slack');
  assert.equal(resolvePushTarget('a'), null);
});

test('isTwilioSmsConfigured checks all three server env vars', () => {
  assert.equal(isTwilioSmsConfigured({}), false);
  assert.equal(
    isTwilioSmsConfigured({
      TWILIO_ACCOUNT_SID: 'AC123',
      TWILIO_AUTH_TOKEN: 'tok',
      TWILIO_FROM_NUMBER: '+15550001111',
    }),
    true
  );
});

test('sendWatchlistNotificationChannels performs real HTTP POST to webhook target and reports SMS skipped when unconfigured', async () => {
  const received: { url: string; body: string }[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      received.push({ url: req.url || '/', body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const webhookUrl = `http://127.0.0.1:${addr.port}/hook`;
    const notif = buildTestWatchlistNotification(null, '2026-11-20T11:30:00.000Z');

    const receipts = await sendWatchlistNotificationChannels(
      notif,
      {
        countryCode: '+1',
        phoneNumber: '4374513634',
        pushTarget: webhookUrl,
        soundEnabled: true,
      },
      {}
    );

    assert.equal(received.length, 1);
    const parsed = JSON.parse(received[0].body);
    assert.equal(parsed.event, 'watchlist_signal_change');
    assert.equal(parsed.notification.symbol, 'AAPL');

    const pushReceipt = receipts.find((r) => r.channel === 'push');
    const smsReceipt = receipts.find((r) => r.channel === 'sms');
    const inAppReceipt = receipts.find((r) => r.channel === 'in_app');
    assert.equal(pushReceipt?.status, 'sent');
    assert.equal(smsReceipt?.status, 'skipped');
    assert.equal(inAppReceipt?.status, 'sent');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
