import { useCallback, useEffect, useState } from 'react';
import { api, tokenStore, type DashboardData } from './api';
import { CheckStrip, DowntimeBars, ResponseChart } from './components/Charts';
import { Chat } from './components/Chat';
import { Investigations } from './components/Investigations';
import { formatDuration, formatMs, formatPercent, formatTime, hostOf, timeAgo } from './format';

const REFRESH_MS = 30_000;

const STATUS_META = {
	operational: { icon: '✓', label: 'All systems operational', tone: 'good' },
	degraded: { icon: '!', label: 'Partial outage', tone: 'serious' },
	outage: { icon: '✕', label: 'Major outage', tone: 'critical' },
	no_data: { icon: '…', label: 'Waiting for first checks', tone: 'neutral' },
} as const;

export function App() {
	const [data, setData] = useState<DashboardData | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const [token, setToken] = useState(tokenStore.get);

	const saveToken = (value: string) => {
		tokenStore.set(value.trim());
		setToken(value);
	};

	const load = useCallback(async () => {
		setLoading(true);
		try {
			setData(await api.dashboard());
			setError(null);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		load();
		const timer = setInterval(() => document.visibilityState === 'visible' && load(), REFRESH_MS);
		return () => clearInterval(timer);
	}, [load]);

	if (!data) {
		return (
			<main className="page">
				<h1>Network Operations Agent</h1>
				<p className={error ? 'error' : 'muted'}>{error ? `⚠ Could not load dashboard: ${error}` : 'Loading…'}</p>
			</main>
		);
	}

	const o = data.overall;
	const status = STATUS_META[o.status];

	return (
		<main className="page">
			<header className="top">
				<div>
					<h1>Network Operations Agent</h1>
					<p className="muted">
						{o.monitoredCount} websites monitored every 5 minutes · last check {timeAgo(o.lastCheckAt)}
					</p>
				</div>
				<div className="top-actions">
					<span className={`status-pill ${status.tone}`}>
						<span aria-hidden="true">{status.icon}</span> {status.label}
					</span>
					<button onClick={load} disabled={loading}>
						{loading ? 'Refreshing…' : 'Refresh'}
					</button>
				</div>
			</header>
			{error && <p className="error">⚠ Refresh failed: {error} (showing last good data)</p>}

			<section className="kpis" aria-label="Key metrics">
				<Kpi label="Websites online" value={`${o.onlineCount} / ${o.monitoredCount}`} />
				<Kpi label="Uptime (24h)" value={formatPercent(o.uptime24h)} />
				<Kpi label="Avg response (24h)" value={formatMs(o.averageResponseTime24h)} />
				<Kpi label="Active incidents" value={String(o.activeIncidentCount)} tone={o.activeIncidentCount > 0 ? 'critical' : undefined} />
				<Kpi label="Total downtime" value={formatDuration(data.downtime.totalMs)} />
				<Kpi label="Mean time to recovery" value={formatDuration(data.downtime.meanTimeToRecoveryMs)} />
			</section>

			<section className="card">
				<Chat token={token} onToken={saveToken} onAnswered={load} />
			</section>

			<section>
				<h2>Websites</h2>
				<div className="sites">
					{data.sites.map((s) => (
						<article className="card site" key={s.url}>
							<header>
								<h3 title={s.url}>{hostOf(s.url)}</h3>
								<SiteStatus online={s.currentlyOnline} />
							</header>
							<dl className="stats">
								<div>
									<dt>Uptime 24h</dt>
									<dd>{formatPercent(s.uptime24h)}</dd>
								</div>
								<div>
									<dt>Avg</dt>
									<dd>{formatMs(s.averageResponseTime)}</dd>
								</div>
								<div>
									<dt>p95</dt>
									<dd>{formatMs(s.p95ResponseTime)}</dd>
								</div>
								<div>
									<dt>Checks 24h</dt>
									<dd>{s.checks24h}</dd>
								</div>
							</dl>
							<ResponseChart points={s.series} label={hostOf(s.url)} />
							<CheckStrip points={s.series} />
							<p className="muted small">
								Last HTTP {s.lastStatusCode ?? '—'} · {timeAgo(s.lastCheckedAt)}
							</p>
						</article>
					))}
				</div>
			</section>

			<div className="two-col">
				<section className="card">
					<h2>Active incidents</h2>
					{data.activeIncidents.length === 0 ? (
						<p className="ok-text">✓ No active incidents</p>
					) : (
						<table>
							<thead>
								<tr>
									<th>Website</th>
									<th>Started</th>
									<th>Duration</th>
									<th>Failure</th>
								</tr>
							</thead>
							<tbody>
								{data.activeIncidents.map((i) => (
									<tr key={i.id ?? i.startedAt}>
										<td>{hostOf(i.url)}</td>
										<td>{formatTime(i.startedAt)}</td>
										<td>{formatDuration(i.durationMs)}</td>
										<td>{i.statusCode ? `HTTP ${i.statusCode}` : (i.failureReason ?? '—')}</td>
									</tr>
								))}
							</tbody>
						</table>
					)}
				</section>
				<section className="card">
					<h2>Downtime by website</h2>
					<DowntimeBars rows={data.downtime.perWebsite} />
					<p className="muted small">
						Average incident {formatDuration(data.downtime.averageMs)} · {o.incidentsHandled} incidents handled in total
					</p>
				</section>
			</div>

			<section className="card">
				<h2>AI investigations</h2>
				<Investigations data={data} token={token} onToken={saveToken} onChanged={load} />
			</section>

			<div className="two-col">
				<section className="card">
					<h2>Incident history</h2>
					{data.incidentHistory.length === 0 ? (
						<p className="muted">No resolved incidents yet.</p>
					) : (
						<div className="scroll">
							<table>
								<thead>
									<tr>
										<th>Website</th>
										<th>Started</th>
										<th>Resolved</th>
										<th>Duration</th>
									</tr>
								</thead>
								<tbody>
									{data.incidentHistory.map((i) => (
										<tr key={i.id ?? i.startedAt}>
											<td>{hostOf(i.url)}</td>
											<td>{formatTime(i.startedAt)}</td>
											<td>{formatTime(i.resolvedAt)}</td>
											<td>{formatDuration(i.durationMs)}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</section>
				<section className="card">
					<h2>Discord notifications</h2>
					{data.notifications.length === 0 ? (
						<p className="muted">No notifications sent yet.</p>
					) : (
						<div className="scroll">
							<table>
								<thead>
									<tr>
										<th>Type</th>
										<th>Website</th>
										<th>Sent</th>
										<th>Delivery</th>
									</tr>
								</thead>
								<tbody>
									{data.notifications.map((n, i) => (
										<tr key={i}>
											<td>{n.type === 'outage' ? '🔴 Outage' : '🟢 Recovery'}</td>
											<td>{hostOf(n.url)}</td>
											<td>{formatTime(n.sentAt)}</td>
											<td className={n.success ? 'ok-text' : 'bad-text'} title={n.error}>
												{n.success ? '✓ Delivered' : '✕ Failed'}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</section>
			</div>

			<section className="card">
				<h2>Recent network checks</h2>
				<div className="scroll">
					<table>
						<thead>
							<tr>
								<th>Time</th>
								<th>Website</th>
								<th>Result</th>
								<th>HTTP</th>
								<th className="num">Response</th>
							</tr>
						</thead>
						<tbody>
							{data.recentChecks.map((c, i) => (
								<tr key={i}>
									<td>{formatTime(c.checkedAt)}</td>
									<td>{hostOf(c.url)}</td>
									<td className={c.online ? 'ok-text' : 'bad-text'}>{c.online ? '✓ Up' : `✕ Down${c.failureReason ? ` (${c.failureReason})` : ''}`}</td>
									<td>{c.statusCode ?? '—'}</td>
									<td className="num">{formatMs(c.responseTime)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</section>

			<footer className="muted small">
				Updated {formatTime(data.generatedAt)} · refreshes every 30 seconds · Cloudflare Workers, Durable Objects &amp; Workers AI
			</footer>
		</main>
	);
}

function Kpi({ label, value, tone }: { label: string; value: string; tone?: 'critical' }) {
	return (
		<div className={`card kpi ${tone ?? ''}`}>
			<span className="kpi-label">{label}</span>
			<span className="kpi-value">{value}</span>
		</div>
	);
}

function SiteStatus({ online }: { online: boolean | null }) {
	if (online === null) return <span className="status-pill neutral">… No data</span>;
	return online ? <span className="status-pill good">✓ Online</span> : <span className="status-pill critical">✕ Offline</span>;
}
