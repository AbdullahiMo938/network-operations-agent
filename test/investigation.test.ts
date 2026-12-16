import { describe, expect, it } from 'vitest';
import {
	analyseIncidentHistory,
	detectRepeatedFailures,
	detectResponseTimeAnomalies,
	fallbackSummary,
	investigate,
	summariseIncident,
} from '../src/lib/investigation';
import { buildDashboard } from '../src/lib/dashboard';
import { calculateMeanTimeToRecovery, formatDuration, percentile } from '../src/lib/analytics';
import { INITIAL_STATE, processCheck } from '../src/lib/state';
import type { AgentState, CheckResult } from '../src/types';
import { makeCheck } from './helpers';

const URL = 'https://shop.example.com';
const NOW = Date.parse('2026-12-16T12:00:00.000Z');

function stateFrom(checks: CheckResult[]): AgentState {
	// checks given oldest -> newest
	return checks.reduce((s, c) => processCheck(s, c).state, INITIAL_STATE);
}

function series(times: number[], url = URL): CheckResult[] {
	return times.map((rt, i) => makeCheck(url, true, (times.length - i) * 5, { responseTime: rt }, NOW));
}

describe('response-time anomaly detection', () => {
	it('flags a degrading trend and spikes', () => {
		const checks = series([100, 110, 95, 105, 100, 98, 102, 101, 99, 103, 600, 650, 700, 620, 680]);
		const a = detectResponseTimeAnomalies(checks, URL);
		expect(a).not.toBeNull();
		expect(a!.trend).toBe('degrading');
		expect(a!.baselineMs).toBeLessThan(110);
		expect(a!.recentAverageMs).toBeGreaterThan(600);
		expect(a!.spikes.length).toBe(5);
	});

	it('returns null for a stable series', () => {
		expect(detectResponseTimeAnomalies(series([100, 105, 98, 110, 102, 99, 104, 101, 97, 103, 100, 106]), URL)).toBeNull();
	});

	it('detects a single isolated spike', () => {
		const a = detectResponseTimeAnomalies(series([100, 105, 98, 110, 102, 99, 104, 2500, 97, 103, 100, 106, 101, 99, 100]), URL);
		expect(a?.trend).toBe('stable');
		expect(a?.spikes).toHaveLength(1);
		expect(a?.spikes[0].responseTime).toBe(2500);
	});

	it('needs enough data before judging', () => {
		expect(detectResponseTimeAnomalies(series([100, 900, 900]), URL)).toBeNull();
	});
});

describe('repeated failures', () => {
	it('detects flapping from repeated incidents in the window', () => {
		const checks: CheckResult[] = [];
		for (let i = 0; i < 4; i++) {
			checks.push(makeCheck(URL, false, 200 - i * 40, {}, NOW), makeCheck(URL, true, 190 - i * 40, {}, NOW));
		}
		const r = detectRepeatedFailures(stateFrom(checks), URL, NOW);
		expect(r).toMatchObject({ incidentsInWindow: 4, flapping: true, consecutiveFailures: 0 });
	});

	it('counts consecutive failed checks', () => {
		const state = stateFrom([makeCheck(URL, true, 30, {}, NOW), makeCheck(URL, false, 20, {}, NOW), makeCheck(URL, false, 10, {}, NOW), makeCheck(URL, false, 5, {}, NOW)]);
		expect(detectRepeatedFailures(state, URL, NOW)).toMatchObject({ consecutiveFailures: 3, flapping: false, recentFailureRate: 75 });
	});

	it('returns null for a healthy site', () => {
		expect(detectRepeatedFailures(stateFrom(series([100, 100, 100])), URL, NOW)).toBeNull();
	});
});

describe('incident history analysis and summaries', () => {
	it('computes MTTR, longest incident and failure reasons', () => {
		const state = stateFrom([
			makeCheck(URL, false, 100, { statusCode: 503 }, NOW),
			makeCheck(URL, true, 90, {}, NOW), // 10 min
			makeCheck('https://b.com', false, 60, { statusCode: null, failureReason: 'timeout' }, NOW),
			makeCheck('https://b.com', true, 30, {}, NOW), // 30 min
		]);
		const h = analyseIncidentHistory(state.incidentHistory, NOW);
		expect(h.totalIncidents).toBe(2);
		expect(h.meanTimeToRecoveryMs).toBe(20 * 60_000);
		expect(h.longestIncident).toMatchObject({ url: 'https://b.com', durationMs: 30 * 60_000 });
		expect(h.failureReasons).toEqual({ 'HTTP 503': 1, timeout: 1 });
		expect(summariseIncident(state.incidentHistory[0], NOW)).toContain('was down for 10 minutes');
	});

	it('summarises an active incident', () => {
		const state = stateFrom([makeCheck(URL, false, 15, { statusCode: 502 }, NOW)]);
		expect(summariseIncident(state.incidentHistory[0], NOW)).toMatch(/has been down for 15 minutes.*HTTP 502/);
	});
});

describe('potential causes and recommendations', () => {
	it('identifies a gateway failure with high confidence', () => {
		const state = stateFrom([...series([100, 100, 100]), makeCheck(URL, false, 1, { statusCode: 502 }, NOW)]);
		const f = investigate(state, [URL], URL, NOW);
		const cause = f.potentialCauses.find((c) => c.url === URL)!;
		expect(cause.cause).toMatch(/Gateway/);
		expect(cause.confidence).toBe('high');
		expect(cause.recommendations.length).toBeGreaterThan(0);
	});

	it('identifies timeouts and connection errors', () => {
		const t = investigate(stateFrom([makeCheck(URL, false, 1, { statusCode: null, failureReason: 'timeout', responseTime: 5000 }, NOW)]), [URL], URL, NOW);
		expect(t.potentialCauses[0].cause).toMatch(/timeout/);
		const n = investigate(stateFrom([makeCheck(URL, false, 1, { statusCode: null, failureReason: 'network_error' }, NOW)]), [URL], URL, NOW);
		expect(n.potentialCauses[0].cause).toMatch(/DNS, TLS/);
	});

	it('detects a widespread outage across all monitored sites', () => {
		const urls = ['https://a.com', 'https://b.com', 'https://c.com'];
		const f = investigate(stateFrom(urls.map((u) => makeCheck(u, false, 1, {}, NOW))), urls, null, NOW);
		expect(f.widespreadOutage).toBe(true);
		expect(f.potentialCauses[0]).toMatchObject({ url: '*', confidence: 'high' });
	});

	it('flags performance degradation as an early warning', () => {
		const f = investigate(stateFrom(series([100, 110, 95, 105, 100, 98, 102, 101, 99, 103, 600, 650, 700, 620, 680])), [URL], null, NOW);
		expect(f.potentialCauses.some((c) => /degrading/i.test(c.cause))).toBe(true);
	});

	it('produces a useful fallback summary without AI', () => {
		const f = investigate(stateFrom([makeCheck(URL, false, 1, { statusCode: 503 }, NOW)]), [URL], null, NOW);
		const text = fallbackSummary(f);
		expect(text).toContain('1 incident(s) on record, 1 active');
		expect(text).toContain('Service unavailable');
		expect(fallbackSummary(investigate(INITIAL_STATE, [URL], null, NOW))).toContain('No unusual');
	});
});

describe('dashboard aggregation', () => {
	it('summarises status, uptime, response times and downtime', () => {
		const A = 'https://a.com';
		const B = 'https://b.com';
		const state = stateFrom([
			makeCheck(A, true, 30, { responseTime: 100 }, NOW),
			makeCheck(A, true, 20, { responseTime: 300 }, NOW),
			makeCheck(B, true, 30, {}, NOW),
			makeCheck(B, false, 10, {}, NOW),
		]);
		const d = buildDashboard(state, [A, B], NOW);
		expect(d.overall.status).toBe('degraded');
		expect(d.overall.onlineCount).toBe(1);
		expect(d.overall.uptime24h).toBe(75);
		const a = d.sites.find((s) => s.url === A)!;
		expect(a).toMatchObject({ uptime24h: 100, averageResponseTime: 200, currentlyOnline: true, checks24h: 2 });
		expect(a.series.map((p) => p.rt)).toEqual([100, 300]); // oldest -> newest
		expect(d.activeIncidents).toHaveLength(1);
		expect(d.activeIncidents[0].durationMs).toBe(10 * 60_000);
		expect(d.downtime.perWebsite[0]).toMatchObject({ url: B, incidents: 1 });
	});

	it('reports no_data before any checks', () => {
		expect(buildDashboard(INITIAL_STATE, ['https://a.com'], NOW).overall.status).toBe('no_data');
	});
});

describe('analytics helpers', () => {
	it('formats durations', () => {
		expect(formatDuration(45_000)).toBe('45 seconds');
		expect(formatDuration(125_000)).toBe('2 minutes, 5 seconds');
		expect(formatDuration(3_660_000)).toBe('1 hours, 1 minutes');
	});
	it('computes percentiles and MTTR', () => {
		expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
		expect(percentile([], 95)).toBeNull();
		expect(calculateMeanTimeToRecovery([])).toBeNull();
	});
});
