// Advanced investigation: deterministic analysis of check and incident history.
// The AI is only asked to explain these findings, so its answers are grounded in real data
// and the investigation still works (with a plain-text summary) if Workers AI is unavailable.

import type {
	AgentState,
	CheckResult,
	Confidence,
	Incident,
	IncidentHistoryAnalysis,
	InvestigationFindings,
	PotentialCause,
	RepeatedFailure,
	ResponseTimeAnomaly,
} from '../types';
import { HOUR_MS, calculateMeanTimeToRecovery, calculateOutageDuration, countBy, formatDuration, mean, median } from './analytics';

const RECENT_WINDOW = 5; // checks treated as "recent" when looking for trends
const MIN_BASELINE = 5; // checks needed before we trust a baseline

/** Response-time anomaly detection using a median/MAD baseline (robust to the spikes we are looking for). */
export function detectResponseTimeAnomalies(checks: CheckResult[], url: string): ResponseTimeAnomaly | null {
	// oldest -> newest, successful checks only (failed checks have meaningless timings)
	const series = checks.filter((c) => c.url === url && c.online).sort((a, b) => a.checkedAt.localeCompare(b.checkedAt));
	if (series.length < MIN_BASELINE + 1) return null;

	const recent = series.slice(-RECENT_WINDOW);
	const baselineChecks = series.length > RECENT_WINDOW + MIN_BASELINE ? series.slice(0, -RECENT_WINDOW) : series;
	const baselineTimes = baselineChecks.map((c) => c.responseTime);
	const baseline = median(baselineTimes)!;
	const mad = median(baselineTimes.map((t) => Math.abs(t - baseline)))!;
	const spikeThreshold = Math.max(baseline * 2, baseline + 3 * 1.4826 * mad, baseline + 200);

	const spikes = series.slice(-20).filter((c) => c.responseTime > spikeThreshold).map((c) => ({ checkedAt: c.checkedAt, responseTime: c.responseTime }));

	const recentAverage = mean(recent.map((c) => c.responseTime))!;
	const changePercent = baseline > 0 ? Math.round(((recentAverage - baseline) / baseline) * 100) : 0;
	const trend: ResponseTimeAnomaly['trend'] =
		changePercent >= 50 && recentAverage - baseline >= 100 ? 'degrading' : changePercent <= -40 ? 'improving' : 'stable';

	if (trend === 'stable' && spikes.length === 0) return null;
	return { url, baselineMs: Math.round(baseline), recentAverageMs: Math.round(recentAverage), changePercent, trend, spikes };
}

export function detectRepeatedFailures(state: AgentState, url: string, now: number, windowHours = 24): RepeatedFailure | null {
	const since = now - windowHours * HOUR_MS;
	const incidentsInWindow = state.incidentHistory.filter((i) => i.url === url && new Date(i.startedAt).getTime() >= since).length;

	const siteChecks = state.recentChecks.filter((c) => c.url === url); // newest first
	let consecutiveFailures = 0;
	for (const c of siteChecks) {
		if (c.online) break;
		consecutiveFailures++;
	}
	const recent = siteChecks.slice(0, 20);
	const recentFailureRate = recent.length ? Math.round((recent.filter((c) => !c.online).length / recent.length) * 100) : 0;
	const flapping = incidentsInWindow >= 3;

	if (incidentsInWindow < 2 && consecutiveFailures < 2 && recentFailureRate < 20) return null;
	return { url, incidentsInWindow, windowHours, consecutiveFailures, recentFailureRate, flapping };
}

export function analyseIncidentHistory(incidents: Incident[], now: number): IncidentHistoryAnalysis {
	let longest: IncidentHistoryAnalysis['longestIncident'] = null;
	const perSite: Record<string, { count: number; totalDowntimeMs: number }> = {};
	for (const incident of incidents) {
		const durationMs = calculateOutageDuration(incident, now);
		if (!longest || durationMs > longest.durationMs) longest = { url: incident.url, durationMs, startedAt: incident.startedAt };
		const entry = (perSite[incident.url] ??= { count: 0, totalDowntimeMs: 0 });
		entry.count++;
		entry.totalDowntimeMs += durationMs;
	}
	return {
		totalIncidents: incidents.length,
		activeIncidents: incidents.filter((i) => i.status === 'active').length,
		resolvedIncidents: incidents.filter((i) => i.status === 'resolved').length,
		meanTimeToRecoveryMs: calculateMeanTimeToRecovery(incidents),
		longestIncident: longest,
		incidentsPerWebsite: Object.entries(perSite)
			.map(([url, v]) => ({ url, ...v }))
			.sort((a, b) => b.count - a.count),
		failureReasons: countBy(incidents, (i) => describeFailure(i.statusCode ?? null, i.failureReason)),
	};
}

export function describeFailure(statusCode: number | null, failureReason?: string): string {
	if (statusCode) return `HTTP ${statusCode}`;
	if (failureReason === 'timeout') return 'timeout';
	if (failureReason === 'network_error') return 'connection error';
	return 'unknown';
}

const STEPS = {
	timeout: [
		'Check server load (CPU, memory, connection count) on the origin.',
		'Run a traceroute/mtr from another region to find where packets are dropped.',
		'Confirm firewall or WAF rules are not silently dropping the monitor’s requests.',
		'Review recent deploys or traffic spikes around the incident start time.',
	],
	network: [
		'Resolve the hostname (dig/nslookup) and confirm DNS records and nameservers are correct.',
		'Check the TLS certificate is valid and not expired (openssl s_client).',
		'Confirm the origin is listening on the expected port and is not refusing connections.',
		'Check the hosting/CDN provider status page for a wider outage.',
	],
	server5xx: [
		'Read the origin application and web-server error logs for the incident window.',
		'Check dependent services (database, cache, upstream APIs) for failures.',
		'Roll back or inspect the most recent deployment.',
		'Check for resource exhaustion (disk, memory, worker processes).',
	],
	gateway: [
		'Check the upstream/origin behind the proxy or load balancer is healthy.',
		'Review load balancer health checks and proxy timeouts.',
		'Inspect upstream logs for slow or crashed requests.',
	],
	unavailable: [
		'Check whether a maintenance window or deploy was in progress.',
		'Check autoscaling and capacity — 503 often means the service is overloaded.',
		'Review rate limits or circuit breakers on the origin.',
	],
	blocked: [
		'Check WAF/bot-protection logs for blocked requests from Cloudflare Workers IPs.',
		'Allow-list the monitor (for example by User-Agent or a monitoring header).',
		'Confirm the endpoint does not require authentication.',
	],
	notFound: ['Confirm the monitored URL is still correct and was not moved or renamed.', 'Check redirects and routing rules for recent changes.'],
	rateLimited: ['Reduce check frequency or allow-list the monitor in the site’s rate limiter.', 'Check whether other clients are exhausting a shared limit.'],
	widespread: [
		'Check Cloudflare and the Workers platform status page.',
		'Verify the Worker can reach the internet (run a check against a known-good host).',
		'Look for a shared dependency of all monitored sites (DNS provider, CDN, hosting provider).',
	],
	degrading: [
		'Compare response-time trend with traffic volume to spot saturation.',
		'Profile slow endpoints and database queries on the origin.',
		'Check for a recent deploy that changed performance.',
	],
	flapping: [
		'Look for a periodic job (backups, cron, GC pauses) aligned with failure times.',
		'Check load-balancer health checks for unhealthy backends rotating in and out.',
		'Consider raising the alert threshold if failures are short blips.',
	],
};

function causeFromCheck(check: CheckResult): Omit<PotentialCause, 'url'> {
	const code = check.statusCode;
	if (check.failureReason === 'timeout')
		return {
			cause: 'Server not responding within the 5s timeout (overload, network path problem or dropped packets)',
			confidence: 'medium',
			evidence: `Request timed out after ${check.responseTime}ms at ${check.checkedAt}`,
			recommendations: STEPS.timeout,
		};
	if (!code)
		return {
			cause: 'Connection could not be established (DNS, TLS or connection refused)',
			confidence: 'medium',
			evidence: `No HTTP response received at ${check.checkedAt}`,
			recommendations: STEPS.network,
		};
	if (code === 502 || code === 504)
		return { cause: 'Gateway/upstream failure behind a proxy or load balancer', confidence: 'high', evidence: `HTTP ${code} at ${check.checkedAt}`, recommendations: STEPS.gateway };
	if (code === 503)
		return { cause: 'Service unavailable: overload or maintenance', confidence: 'high', evidence: `HTTP 503 at ${check.checkedAt}`, recommendations: STEPS.unavailable };
	if (code >= 500)
		return { cause: 'Origin application error', confidence: 'high', evidence: `HTTP ${code} at ${check.checkedAt}`, recommendations: STEPS.server5xx };
	if (code === 429)
		return { cause: 'Monitor is being rate limited', confidence: 'high', evidence: `HTTP 429 at ${check.checkedAt}`, recommendations: STEPS.rateLimited };
	if (code === 401 || code === 403)
		return { cause: 'Requests blocked by WAF/bot protection or authentication', confidence: 'medium', evidence: `HTTP ${code} at ${check.checkedAt}`, recommendations: STEPS.blocked };
	if (code === 404 || code === 410)
		return { cause: 'Monitored URL no longer exists or routing changed', confidence: 'high', evidence: `HTTP ${code} at ${check.checkedAt}`, recommendations: STEPS.notFound };
	return { cause: `Unexpected HTTP ${code} response`, confidence: 'low', evidence: `HTTP ${code} at ${check.checkedAt}`, recommendations: STEPS.server5xx };
}

export function identifyPotentialCauses(
	state: AgentState,
	urls: string[],
	anomalies: ResponseTimeAnomaly[],
	repeated: RepeatedFailure[],
	widespread: boolean,
): PotentialCause[] {
	const causes: PotentialCause[] = [];

	if (widespread) {
		causes.push({
			url: '*',
			cause: 'All monitored sites failing at once: likely a monitoring-side or shared-dependency problem',
			confidence: 'high',
			evidence: `${urls.length} of ${urls.length} sites failed their latest check`,
			recommendations: STEPS.widespread,
		});
	}

	for (const url of urls) {
		const siteChecks = state.recentChecks.filter((c) => c.url === url);
		const latestFailure = siteChecks.find((c) => !c.online);
		const isDown = siteChecks[0] && !siteChecks[0].online;
		const hadIncident = state.incidentHistory.some((i) => i.url === url);

		if (latestFailure && (isDown || hadIncident)) {
			const base = causeFromCheck(latestFailure);
			causes.push({ url, ...base, confidence: isDown ? base.confidence : downgrade(base.confidence) });
		}

		const anomaly = anomalies.find((a) => a.url === url);
		if (anomaly?.trend === 'degrading') {
			causes.push({
				url,
				cause: isDown ? 'Performance degraded before the outage (resource saturation is likely)' : 'Response times degrading: possible early sign of overload',
				confidence: isDown ? 'medium' : 'low',
				evidence: `Recent average ${anomaly.recentAverageMs}ms vs baseline ${anomaly.baselineMs}ms (+${anomaly.changePercent}%)`,
				recommendations: STEPS.degrading,
			});
		}

		const rep = repeated.find((r) => r.url === url);
		if (rep?.flapping) {
			causes.push({
				url,
				cause: 'Intermittent instability (site repeatedly going down and recovering)',
				confidence: 'medium',
				evidence: `${rep.incidentsInWindow} incidents in the last ${rep.windowHours}h`,
				recommendations: STEPS.flapping,
			});
		}
	}
	return causes;
}

function downgrade(c: Confidence): Confidence {
	return c === 'high' ? 'medium' : 'low';
}

export function summariseIncident(incident: Incident, now: number): string {
	const duration = formatDuration(calculateOutageDuration(incident, now));
	const reason = describeFailure(incident.statusCode ?? null, incident.failureReason);
	return incident.status === 'active'
		? `${incident.url} has been down for ${duration} (since ${incident.startedAt}, ${reason}).`
		: `${incident.url} was down for ${duration} from ${incident.startedAt} to ${incident.resolvedAt} (${reason}).`;
}

/** Run every analysis for the given scope (one URL, or all monitored URLs when target is null). */
export function investigate(state: AgentState, monitoredUrls: string[], target: string | null, now: number = Date.now()): InvestigationFindings {
	const allUrls = [...new Set([...monitoredUrls, ...state.recentChecks.map((c) => c.url)])];
	const scope = target ? [target] : allUrls;
	const scopedChecks = state.recentChecks.filter((c) => scope.includes(c.url));
	const scopedIncidents = state.incidentHistory.filter((i) => scope.includes(i.url));

	const anomalies = scope.map((url) => detectResponseTimeAnomalies(state.recentChecks, url)).filter((a): a is ResponseTimeAnomaly => a !== null);
	const repeated = scope.map((url) => detectRepeatedFailures(state, url, now)).filter((r): r is RepeatedFailure => r !== null);

	// Widespread = every monitored site's latest check failed (always judged across all sites, not just the scope).
	const latestPerSite = monitoredUrls.map((url) => state.recentChecks.find((c) => c.url === url)).filter(Boolean) as CheckResult[];
	const widespread = latestPerSite.length >= 2 && latestPerSite.every((c) => !c.online);

	return {
		analysedAt: new Date(now).toISOString(),
		scope,
		checksAnalysed: scopedChecks.length,
		responseTimeAnomalies: anomalies,
		repeatedFailures: repeated,
		incidentHistory: analyseIncidentHistory(scopedIncidents, now),
		potentialCauses: identifyPotentialCauses(state, scope, anomalies, repeated, widespread),
		incidentSummaries: [...scopedIncidents]
			.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
			.slice(0, 10)
			.map((i) => summariseIncident(i, now)),
		widespreadOutage: widespread,
	};
}

/** Plain-text summary used when Workers AI is unavailable, and as grounding for the AI. */
export function fallbackSummary(f: InvestigationFindings): string {
	const lines: string[] = [];
	const h = f.incidentHistory;
	lines.push(
		`Analysed ${f.checksAnalysed} checks across ${f.scope.length} site(s). ${h.totalIncidents} incident(s) on record, ${h.activeIncidents} active.` +
			(h.meanTimeToRecoveryMs !== null ? ` Mean time to recovery: ${formatDuration(h.meanTimeToRecoveryMs)}.` : ''),
	);
	if (f.widespreadOutage) lines.push('All monitored sites are failing at once — check the monitoring side and shared dependencies first.');
	for (const a of f.responseTimeAnomalies) {
		lines.push(`${a.url}: response time ${a.trend} (recent ${a.recentAverageMs}ms vs baseline ${a.baselineMs}ms, ${a.spikes.length} spike(s)).`);
	}
	for (const r of f.repeatedFailures) {
		lines.push(`${r.url}: ${r.incidentsInWindow} incident(s) in ${r.windowHours}h, ${r.consecutiveFailures} consecutive failed check(s)${r.flapping ? ' — flapping' : ''}.`);
	}
	for (const c of f.potentialCauses) {
		lines.push(`Possible cause for ${c.url === '*' ? 'all sites' : c.url} (${c.confidence} confidence): ${c.cause}. Next step: ${c.recommendations[0]}`);
	}
	if (f.potentialCauses.length === 0 && f.responseTimeAnomalies.length === 0 && f.repeatedFailures.length === 0) {
		lines.push('No unusual response-time patterns, repeated failures or active problems were found.');
	}
	return lines.join('\n');
}
