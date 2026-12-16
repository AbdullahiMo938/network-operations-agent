import { describe, expect, it, vi } from 'vitest';
import { checkEndpoint, parseMonitoredUrls, runMonitoringCycle, DEFAULT_MONITORED_URLS, type EndpointResult } from '../src/lib/monitoring';
import { createMemoryStore, createTestLogger } from './helpers';

const A = 'https://a.example.com';
const B = 'https://b.example.com';

const up: EndpointResult = { online: true, statusCode: 200, responseTime: 120 };
const down: EndpointResult = { online: false, statusCode: 503, responseTime: 80, failureReason: 'http_error' };

function setup(results: Record<string, EndpointResult | (() => EndpointResult)>) {
	const store = createMemoryStore();
	const notify = vi.fn(async (_message: string) => {});
	const { log, lines } = createTestLogger();
	const check = vi.fn(async (url: string) => {
		const r = results[url];
		return typeof r === 'function' ? r() : r;
	});
	const run = (urls = Object.keys(results)) => runMonitoringCycle(urls, { store, check, notify, log, retryDelayMs: 0 });
	return { store, notify, check, run, lines, results };
}

describe('runMonitoringCycle', () => {
	it('sends one outage alert and records the incident and notification', async () => {
		const t = setup({ [A]: down, [B]: up });
		const summary = await t.run();

		expect(summary).toMatchObject({ checked: 2, online: 1, offline: 1, incidentsOpened: [A], notificationsSent: 1 });
		expect(t.notify).toHaveBeenCalledTimes(1);
		expect(t.notify.mock.calls[0][0]).toContain('WEBSITE DOWN');
		expect(t.notify.mock.calls[0][0]).toContain('HTTP 503');
		expect(t.store.state().activeIncidents).toEqual([A]);
		expect(t.store.state().notifications[0]).toMatchObject({ url: A, type: 'outage', success: true });
	});

	it('does not send duplicate alerts while an outage continues', async () => {
		const t = setup({ [A]: down });
		await t.run();
		await t.run();
		await t.run();
		expect(t.notify).toHaveBeenCalledTimes(1);
		expect(t.store.state().incidentHistory).toHaveLength(1);
		expect(t.store.state().recentChecks).toHaveLength(3);
	});

	it('sends a recovery alert with the outage duration when the site comes back', async () => {
		const t = setup({ [A]: down });
		await t.run();
		t.results[A] = up;
		const summary = await t.run();

		expect(summary.incidentsResolved).toEqual([A]);
		expect(t.notify).toHaveBeenCalledTimes(2);
		expect(t.notify.mock.calls[1][0]).toContain('WEBSITE RECOVERED');
		expect(t.notify.mock.calls[1][0]).toContain('Outage duration');
		expect(t.store.state().notifications.map((n) => n.type)).toEqual(['recovery', 'outage']);
	});

	it('re-checks a failing site once before declaring an outage (no alert for a single blip)', async () => {
		let calls = 0;
		const t = setup({ [A]: () => (calls++ === 0 ? down : up) });
		const summary = await t.run();
		expect(t.check).toHaveBeenCalledTimes(2);
		expect(summary.incidentsOpened).toEqual([]);
		expect(t.notify).not.toHaveBeenCalled();
	});

	it('keeps monitoring and records a failed delivery when Discord is down', async () => {
		const t = setup({ [A]: down, [B]: down });
		t.notify.mockRejectedValueOnce(new Error('Discord webhook failed with HTTP 500'));
		const summary = await t.run();

		expect(summary.notificationsFailed).toBe(1);
		expect(summary.notificationsSent).toBe(1);
		expect(t.store.state().activeIncidents).toEqual([A, B]);
		const failed = t.store.state().notifications.find((n) => !n.success);
		expect(failed).toMatchObject({ success: false, error: 'Discord webhook failed with HTTP 500' });
		expect(t.lines.some((l) => l.event === 'discord.failed' && l.level === 'error')).toBe(true);
	});

	it('isolates a failure on one site from the others', async () => {
		const t = setup({ [A]: up, [B]: up });
		const original = t.store.processCheck;
		t.store.processCheck = async (check) => {
			if (check.url === A) throw new Error('storage unavailable');
			return original(check);
		};
		const summary = await t.run();
		expect(summary.errors).toEqual([{ url: A, error: 'storage unavailable' }]);
		expect(t.store.state().recentChecks.map((c) => c.url)).toEqual([B]);
	});

	it('isolates a check that throws', async () => {
		const t = setup({ [A]: up, [B]: up });
		t.check.mockImplementation(async (url: string) => {
			if (url === A) throw new Error('boom');
			return up;
		});
		const summary = await t.run();
		expect(summary.errors).toHaveLength(1);
		expect(summary.checked).toBe(1);
	});

	it('flags a widespread outage when every site fails', async () => {
		const t = setup({ [A]: down, [B]: down });
		const summary = await t.run();
		expect(summary.widespreadOutage).toBe(true);
		expect(t.notify.mock.calls[0][0]).toContain('monitoring side');
	});
});

describe('checkEndpoint', () => {
	it('reports an online site', async () => {
		const fetchImpl = vi.fn(async () => new Response('ok', { status: 200 }));
		const r = await checkEndpoint('https://x.com', { fetchImpl: fetchImpl as unknown as typeof fetch });
		expect(r).toMatchObject({ online: true, statusCode: 200 });
		expect(r.failureReason).toBeUndefined();
	});

	it('classifies HTTP errors', async () => {
		const fetchImpl = async () => new Response('err', { status: 500 });
		expect(await checkEndpoint('https://x.com', { fetchImpl })).toMatchObject({ online: false, statusCode: 500, failureReason: 'http_error' });
	});

	it('classifies timeouts', async () => {
		const fetchImpl = (_: unknown, init?: RequestInit) =>
			new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)));
		const r = await checkEndpoint('https://x.com', { fetchImpl: fetchImpl as typeof fetch, timeoutMs: 20 });
		expect(r).toMatchObject({ online: false, statusCode: null, failureReason: 'timeout' });
	});

	it('classifies connection errors', async () => {
		const fetchImpl = async () => {
			throw new TypeError('fetch failed');
		};
		expect(await checkEndpoint('https://x.com', { fetchImpl })).toMatchObject({ online: false, statusCode: null, failureReason: 'network_error' });
	});
});

describe('parseMonitoredUrls', () => {
	it('parses, trims, de-duplicates and drops invalid entries', () => {
		const { log, lines } = createTestLogger();
		expect(parseMonitoredUrls(' https://a.com , ftp://bad, not a url, https://a.com,http://b.com', log)).toEqual(['https://a.com', 'http://b.com']);
		expect(lines.filter((l) => l.event === 'monitoring.invalid_url_skipped')).toHaveLength(2);
	});

	it('falls back to defaults', () => {
		expect(parseMonitoredUrls(undefined)).toEqual(DEFAULT_MONITORED_URLS);
		expect(parseMonitoredUrls('nonsense')).toEqual(DEFAULT_MONITORED_URLS);
	});
});
