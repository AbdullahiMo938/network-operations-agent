import type { AgentState, DashboardData, OverallStatus, SiteSummary } from '../types';
import {
	DAY_MS,
	calculateActiveDowntime,
	calculateAverageDowntime,
	calculateDowntimePerWebsite,
	calculateMeanTimeToRecovery,
	calculateOutageDuration,
	calculateTotalDowntime,
	checksSince,
	mean,
	percentage,
	percentile,
} from './analytics';

const SERIES_POINTS = 60;

export function buildDashboard(state: AgentState, monitoredUrls: string[], now: number = Date.now()): DashboardData {
	const checks = state.recentChecks; // newest first
	const last24h = checksSince(checks, now - DAY_MS);
	const incidents = state.incidentHistory;

	// Include sites that were checked ad hoc (via /ask) as well as the configured list.
	const urls = [...new Set([...monitoredUrls, ...state.activeIncidents])];

	const sites: SiteSummary[] = urls.map((url) => {
		const siteChecks = checks.filter((c) => c.url === url);
		const site24h = last24h.filter((c) => c.url === url);
		const latest = siteChecks[0] ?? null;
		const okTimes = site24h.filter((c) => c.online).map((c) => c.responseTime);
		const avg = mean(okTimes);
		return {
			url,
			currentlyOnline: latest ? latest.online : null,
			lastCheckedAt: latest?.checkedAt ?? null,
			lastStatusCode: latest?.statusCode ?? null,
			uptime24h: percentage(site24h.filter((c) => c.online).length, site24h.length),
			uptimeAll: percentage(siteChecks.filter((c) => c.online).length, siteChecks.length),
			averageResponseTime: avg === null ? null : Math.round(avg),
			p95ResponseTime: percentile(okTimes, 95),
			checks24h: site24h.length,
			activeIncident: state.activeIncidents.includes(url),
			series: siteChecks
				.slice(0, SERIES_POINTS)
				.reverse()
				.map((c) => ({ t: c.checkedAt, rt: c.responseTime, ok: c.online })),
		};
	});

	const checkedSites = sites.filter((s) => s.currentlyOnline !== null);
	const onlineCount = checkedSites.filter((s) => s.currentlyOnline).length;
	let status: OverallStatus = 'no_data';
	if (checkedSites.length > 0) {
		if (onlineCount === checkedSites.length && state.activeIncidents.length === 0) status = 'operational';
		else if (onlineCount === 0) status = 'outage';
		else status = 'degraded';
	}

	const okTimes24h = last24h.filter((c) => c.online).map((c) => c.responseTime);
	const avg24h = mean(okTimes24h);
	const withDuration = (list: typeof incidents) => list.map((i) => ({ ...i, durationMs: calculateOutageDuration(i, now) }));

	return {
		generatedAt: new Date(now).toISOString(),
		overall: {
			status,
			monitoredCount: urls.length,
			onlineCount,
			activeIncidentCount: state.activeIncidents.length,
			incidentsHandled: state.incidentsHandled,
			lastCheckAt: checks[0]?.checkedAt ?? null,
			uptime24h: percentage(last24h.filter((c) => c.online).length, last24h.length),
			averageResponseTime24h: avg24h === null ? null : Math.round(avg24h),
		},
		sites,
		activeIncidents: withDuration(incidents.filter((i) => i.status === 'active')),
		incidentHistory: withDuration(incidents.filter((i) => i.status === 'resolved'))
			.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
			.slice(0, 50),
		downtime: {
			totalMs: calculateTotalDowntime(incidents, now),
			averageMs: Math.round(calculateAverageDowntime(incidents, now)),
			activeMs: calculateActiveDowntime(incidents, now),
			meanTimeToRecoveryMs: calculateMeanTimeToRecovery(incidents),
			perWebsite: calculateDowntimePerWebsite(incidents, now).map(({ url, totalDowntimeMs, incidents: count }) => ({
				url,
				totalDowntimeMs,
				incidents: count,
			})),
		},
		recentChecks: checks.slice(0, 30),
		notifications: state.notifications.slice(0, 30),
		investigations: (state.investigations ?? []).slice(0, 10).map(({ id, createdAt, target, question, summary, aiGenerated }) => ({
			id,
			createdAt,
			target,
			question,
			summary,
			aiGenerated,
		})),
	};
}
