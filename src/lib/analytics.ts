import type { CheckResult, Incident } from '../types';

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

export function calculateOutageDuration(incident: Incident, now: number = Date.now()): number {
	const start = new Date(incident.startedAt).getTime();
	const end = incident.resolvedAt ? new Date(incident.resolvedAt).getTime() : now;
	return Math.max(0, end - start);
}

export function formatDuration(milliseconds: number): string {
	const totalSeconds = Math.floor(Math.max(0, milliseconds) / 1000);
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = totalSeconds % 60;

	if (hours > 0) return `${hours} hours, ${minutes} minutes`;
	if (minutes > 0) return `${minutes} minutes, ${seconds} seconds`;
	return `${seconds} seconds`;
}

export function analyseIncidents(incidents: Incident[], now: number = Date.now()) {
	const counts = countBy(incidents, (i) => i.url);
	return incidents.map((incident) => {
		const durationMs = calculateOutageDuration(incident, now);
		return {
			url: incident.url,
			status: incident.status,
			startedAt: incident.startedAt,
			resolvedAt: incident.resolvedAt,
			durationMs,
			duration: formatDuration(durationMs),
			totalIncidents: counts[incident.url],
		};
	});
}

export function getMostUnreliableWebsites(incidents: Incident[]) {
	return Object.entries(countBy(incidents, (i) => i.url))
		.map(([url, totalIncidents]) => ({ url, totalIncidents }))
		.sort((a, b) => b.totalIncidents - a.totalIncidents);
}

export function calculateTotalDowntime(incidents: Incident[], now: number = Date.now()): number {
	return incidents.reduce((total, incident) => total + calculateOutageDuration(incident, now), 0);
}

export function calculateAverageDowntime(incidents: Incident[], now: number = Date.now()): number {
	return incidents.length === 0 ? 0 : calculateTotalDowntime(incidents, now) / incidents.length;
}

export function calculateDowntimePerWebsite(incidents: Incident[], now: number = Date.now()) {
	const downtime: Record<string, { ms: number; count: number }> = {};
	for (const incident of incidents) {
		const entry = (downtime[incident.url] ??= { ms: 0, count: 0 });
		entry.ms += calculateOutageDuration(incident, now);
		entry.count++;
	}
	return Object.entries(downtime)
		.map(([url, { ms, count }]) => ({ url, totalDowntimeMs: ms, totalDowntime: formatDuration(ms), incidents: count }))
		.sort((a, b) => b.totalDowntimeMs - a.totalDowntimeMs);
}

export function calculateActiveDowntime(incidents: Incident[], now: number = Date.now()): number {
	return calculateTotalDowntime(
		incidents.filter((i) => i.status === 'active'),
		now,
	);
}

/** Mean time to recovery across resolved incidents, or null when none are resolved. */
export function calculateMeanTimeToRecovery(incidents: Incident[]): number | null {
	const resolved = incidents.filter((i) => i.status === 'resolved' && i.resolvedAt);
	if (resolved.length === 0) return null;
	return Math.round(calculateTotalDowntime(resolved) / resolved.length);
}

export function calculateUptimePercentage(checks: CheckResult[]) {
	const stats: Record<string, { total: number; online: number }> = {};
	for (const check of checks) {
		const entry = (stats[check.url] ??= { total: 0, online: 0 });
		entry.total++;
		if (check.online) entry.online++;
	}
	return Object.entries(stats).map(([url, s]) => ({
		url,
		totalChecks: s.total,
		successfulChecks: s.online,
		failedChecks: s.total - s.online,
		uptimePercentage: percentage(s.online, s.total),
	}));
}

export function calculateAverageResponseTime(checks: CheckResult[]) {
	const stats: Record<string, { total: number; responseTime: number }> = {};
	for (const check of checks) {
		const entry = (stats[check.url] ??= { total: 0, responseTime: 0 });
		entry.total++;
		entry.responseTime += check.responseTime;
	}
	return Object.entries(stats).map(([url, s]) => ({
		url,
		totalChecks: s.total,
		averageResponseTime: Math.round(s.responseTime / s.total),
	}));
}

export function getSlowestWebsites(checks: CheckResult[]) {
	return calculateAverageResponseTime(checks).sort((a, b) => b.averageResponseTime - a.averageResponseTime);
}

export function countActiveIncidents(incidents: Incident[]): number {
	return incidents.filter((i) => i.status === 'active').length;
}

export function getLongestActiveIncident(incidents: Incident[], now: number = Date.now()) {
	const active = incidents.filter((i) => i.status === 'active');
	if (active.length === 0) return null;
	return active
		.map((incident) => {
			const durationMs = calculateOutageDuration(incident, now);
			return { url: incident.url, durationMs, duration: formatDuration(durationMs), startedAt: incident.startedAt };
		})
		.sort((a, b) => b.durationMs - a.durationMs)[0];
}

// ---- helpers ----

export function percentage(part: number, total: number): number | null {
	if (total === 0) return null;
	return Number(((part / total) * 100).toFixed(2));
}

export function mean(values: number[]): number | null {
	if (values.length === 0) return null;
	return values.reduce((a, b) => a + b, 0) / values.length;
}

export function median(values: number[]): number | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Nearest-rank percentile (p in 0..100). */
export function percentile(values: number[], p: number): number | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const rank = Math.ceil((p / 100) * sorted.length);
	return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

export function countBy<T>(items: T[], key: (item: T) => string): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const item of items) counts[key(item)] = (counts[key(item)] ?? 0) + 1;
	return counts;
}

export function checksSince(checks: CheckResult[], sinceMs: number): CheckResult[] {
	return checks.filter((c) => new Date(c.checkedAt).getTime() >= sinceMs);
}
