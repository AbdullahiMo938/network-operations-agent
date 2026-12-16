import type { CheckResult, CheckTransition, FailureReason, NotificationRecord } from '../types';
import { outageMessage, recoveryMessage } from './discord';
import type { Logger } from './logger';

export const DEFAULT_MONITORED_URLS = ['https://example.com', 'https://github.com', 'https://cloudflare.com'];

export type EndpointResult = Omit<CheckResult, 'url' | 'checkedAt'>;

export async function checkEndpoint(url: string, options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {}): Promise<EndpointResult> {
	const { timeoutMs = 5000, fetchImpl = fetch } = options;
	const start = Date.now();
	try {
		const response = await fetchImpl(url, {
			method: 'GET',
			redirect: 'follow',
			headers: { 'User-Agent': 'NetworkOperationsAgent/1.0 (+uptime monitor)' },
			signal: AbortSignal.timeout(timeoutMs),
		});
		// We only need the status; release the body so the connection is freed.
		await response.body?.cancel().catch(() => {});
		return {
			online: response.ok,
			statusCode: response.status,
			responseTime: Date.now() - start,
			...(response.ok ? {} : { failureReason: 'http_error' as const }),
		};
	} catch (error) {
		const failureReason: FailureReason =
			error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError') ? 'timeout' : 'network_error';
		return { online: false, statusCode: null, responseTime: Date.now() - start, failureReason };
	}
}

/** Parse the comma-separated MONITORED_URLS variable, dropping anything that is not a valid http(s) URL. */
export function parseMonitoredUrls(raw: string | undefined, log?: Logger): string[] {
	if (!raw || !raw.trim()) return DEFAULT_MONITORED_URLS;
	const urls: string[] = [];
	for (const part of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
		try {
			const u = new URL(part);
			if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('bad protocol');
			urls.push(part);
		} catch {
			log?.warn('monitoring.invalid_url_skipped', { value: part });
		}
	}
	return urls.length ? [...new Set(urls)] : DEFAULT_MONITORED_URLS;
}

/** What the monitoring cycle needs from the Durable Object (an RPC stub in production, a fake in tests). */
export type MonitoringStore = {
	processCheck(check: CheckResult): Promise<CheckTransition>;
	recordNotification(notification: NotificationRecord): Promise<void>;
};

export type MonitoringDeps = {
	store: MonitoringStore;
	check: (url: string) => Promise<EndpointResult>;
	notify: (message: string) => Promise<void>;
	log: Logger;
	now?: () => Date;
	/** Re-check a failing site once before declaring an outage, to avoid alerting on a single blip. */
	retryDelayMs?: number;
};

export type CycleSummary = {
	checked: number;
	online: number;
	offline: number;
	incidentsOpened: string[];
	incidentsResolved: string[];
	notificationsSent: number;
	notificationsFailed: number;
	widespreadOutage: boolean;
	errors: { url: string; error: string }[];
};

/**
 * One scheduled monitoring run: check every site, record results, open/resolve incidents and
 * send at most one Discord message per incident transition. A failure on one site (or in Discord)
 * never stops the other sites from being processed.
 */
export async function runMonitoringCycle(urls: string[], deps: MonitoringDeps): Promise<CycleSummary> {
	const { store, check, notify, log, now = () => new Date(), retryDelayMs = 1000 } = deps;
	const summary: CycleSummary = {
		checked: 0,
		online: 0,
		offline: 0,
		incidentsOpened: [],
		incidentsResolved: [],
		notificationsSent: 0,
		notificationsFailed: 0,
		widespreadOutage: false,
		errors: [],
	};

	const checkWithRetry = async (url: string): Promise<EndpointResult> => {
		const first = await check(url);
		if (first.online) return first;
		if (retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
		const second = await check(url);
		log.info('monitoring.retry', { url, firstStatus: first.statusCode, retryOnline: second.online });
		return second;
	};

	// Checks run in parallel; state updates run one at a time (the Durable Object serialises them anyway).
	const results = await Promise.allSettled(urls.map((url) => checkWithRetry(url)));
	const offlineCount = results.filter((r) => r.status === 'fulfilled' && !r.value.online).length;
	summary.widespreadOutage = urls.length >= 2 && offlineCount === urls.length;
	if (summary.widespreadOutage) {
		log.warn('monitoring.widespread_outage', { offline: offlineCount, total: urls.length });
	}

	for (let i = 0; i < urls.length; i++) {
		const url = urls[i];
		const settled = results[i];
		try {
			if (settled.status === 'rejected') throw settled.reason;
			const at = now().toISOString();
			const result: CheckResult = { url, checkedAt: at, ...settled.value };
			summary.checked++;
			if (result.online) summary.online++;
			else summary.offline++;

			log.info('monitoring.check', {
				url,
				online: result.online,
				statusCode: result.statusCode,
				responseTime: result.responseTime,
				failureReason: result.failureReason,
			});

			const { transition, incident } = await store.processCheck(result);
			if (transition === 'none') continue;

			const type = transition === 'opened' ? 'outage' : 'recovery';
			if (transition === 'opened') summary.incidentsOpened.push(url);
			else summary.incidentsResolved.push(url);

			let message = transition === 'opened' ? outageMessage(result, at) : recoveryMessage(result, incident, at);
			if (transition === 'opened' && summary.widespreadOutage) {
				message += '\n⚠️ Every monitored site is failing: the problem may be on the monitoring side or a shared dependency.';
			}

			const notification: NotificationRecord = { url, type, sentAt: at, success: false };
			try {
				await notify(message);
				notification.success = true;
				summary.notificationsSent++;
				log.info('discord.sent', { url, type });
			} catch (error) {
				notification.error = error instanceof Error ? error.message : String(error);
				summary.notificationsFailed++;
				log.error('discord.failed', { url, type, error });
			}
			await store.recordNotification(notification);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			summary.errors.push({ url, error: message });
			log.error('monitoring.site_failed', { url, error });
		}
	}

	log.info('monitoring.cycle_complete', { ...summary });
	return summary;
}
