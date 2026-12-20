import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, tokenStore, type DashboardData } from './api';
import { Chat } from './components/Chat';
import { CheckBars } from './components/CheckBars';
import { Investigations } from './components/Investigations';
import { describeFailure, formatDuration, formatMs, formatPercent, formatTime, hostOf, timeAgo } from './format';

const REFRESH_MS = 30_000;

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
			<header className="band no_data">
				<p className="name">Network Operations Agent</p>
				<h1>{error ? 'The dashboard could not load' : 'Loading'}</h1>
				{error && <p className="lede">{error}. It will try again in 30 seconds.</p>}
			</header>
		);
	}

	const { overall, downtime } = data;
	const incidents = [...data.activeIncidents, ...data.incidentHistory];

	return (
		<>
			<header className={`band ${overall.status}`}>
				<div className="band-top">
					<p className="name">Network Operations Agent</p>
					<button onClick={load} disabled={loading}>
						{loading ? 'Refreshing' : 'Refresh'}
					</button>
				</div>
				<h1>{headline(data)}</h1>
				<p className="lede">
					Last checked {timeAgo(overall.lastCheckAt)}.
					{overall.uptime24h !== null &&
						` Over 24 hours: ${formatPercent(overall.uptime24h)} uptime, ${formatMs(overall.averageResponseTime24h)} average response.`}
				</p>
				{error && <p className="lede">Could not refresh ({error}). These are the last known results.</p>}
			</header>

			<main className="layout">
				<section className="sites" aria-labelledby="sites-title">
					<h2 id="sites-title">Websites</h2>
					{data.sites.map((s) => (
						<article className="site" key={s.url}>
							<div className="site-name">
								<h3 title={s.url}>{hostOf(s.url)}</h3>
								<SiteState online={s.currentlyOnline} statusCode={s.lastStatusCode} />
							</div>
							<CheckBars points={s.series} label={hostOf(s.url)} />
							<dl>
								<Figure label="Average" value={formatMs(s.averageResponseTime)} />
								<Figure label="95th pct." value={formatMs(s.p95ResponseTime)} />
								<Figure label="Uptime 24h" value={formatPercent(s.uptime24h)} />
							</dl>
						</article>
					))}
				</section>

				<aside className="chat-pane" aria-labelledby="chat-title">
					<Chat token={token} onAnswered={load} />
				</aside>

				<div className="rest">
					<section aria-labelledby="incidents-title">
						<h2 id="incidents-title">Incidents</h2>
						{incidents.length === 0 ? (
							<p>No website has gone down since monitoring started.</p>
						) : (
							<>
								<p>
									{formatDuration(downtime.totalMs)} of downtime in total
									{downtime.meanTimeToRecoveryMs !== null && `, ${formatDuration(downtime.meanTimeToRecoveryMs)} to recover on average`}.
								</p>
								<Table head={['Website', 'Went down', 'Lasted', 'Cause', 'State']}>
									{incidents.map((i) => (
										<tr key={i.id ?? i.startedAt}>
											<th scope="row">{hostOf(i.url)}</th>
											<td>{formatTime(i.startedAt)}</td>
											<td>{formatDuration(i.durationMs)}</td>
											<td>{describeFailure(i.statusCode, i.failureReason)}</td>
											<td className={i.status === 'active' ? 'bad' : undefined}>{i.status === 'active' ? 'Still down' : 'Resolved'}</td>
										</tr>
									))}
								</Table>
								{downtime.perWebsite.length > 1 && (
									<Table head={['Website', 'Incidents', 'Total downtime']}>
										{downtime.perWebsite.map((r) => (
											<tr key={r.url}>
												<th scope="row">{hostOf(r.url)}</th>
												<td>{r.incidents}</td>
												<td>{formatDuration(r.totalDowntimeMs)}</td>
											</tr>
										))}
									</Table>
								)}
							</>
						)}
					</section>

					<section aria-labelledby="alerts-title">
						<h2 id="alerts-title">Discord alerts</h2>
						{data.notifications.length === 0 ? (
							<p>None sent yet. One goes out when a website goes down, and another when it recovers.</p>
						) : (
							<Table head={['Website', 'Alert', 'Sent', 'Delivery']}>
								{data.notifications.map((n, i) => (
									<tr key={i}>
										<th scope="row">{hostOf(n.url)}</th>
										<td>{n.type === 'outage' ? 'Outage' : 'Recovery'}</td>
										<td>{formatTime(n.sentAt)}</td>
										<td className={n.success ? undefined : 'bad'} title={n.error}>
											{n.success ? 'Delivered' : 'Failed'}
										</td>
									</tr>
								))}
							</Table>
						)}
					</section>

					<section aria-labelledby="investigations-title">
						<h2 id="investigations-title">Investigations</h2>
						<Investigations data={data} token={token} onToken={saveToken} onChanged={load} />
					</section>

					<section aria-labelledby="checks-title">
						<h2 id="checks-title">Recent checks</h2>
						<Table head={['Website', 'Checked', 'Result', 'Response']}>
							{data.recentChecks.map((c, i) => (
								<tr key={i}>
									<th scope="row">{hostOf(c.url)}</th>
									<td>{formatTime(c.checkedAt)}</td>
									<td className={c.online ? undefined : 'bad'}>{c.online ? `Up (HTTP ${c.statusCode})` : describeFailure(c.statusCode, c.failureReason)}</td>
									<td>{formatMs(c.responseTime)}</td>
								</tr>
							))}
						</Table>
					</section>
				</div>
			</main>

			<footer>
				Checks run every 5 minutes and this page refreshes every 30 seconds. Runs on Cloudflare Workers, Durable Objects and Workers AI.{' '}
				<a href="https://github.com/AbdullahiMo938/network-operations-agent">Source code</a>
			</footer>
		</>
	);
}

/** Says what is happening, naming the websites that are down. */
function headline({ overall, sites }: DashboardData): string {
	if (overall.status === 'no_data') return 'Waiting for the first checks';
	if (overall.status === 'operational') return `All ${overall.monitoredCount} websites are up`;
	if (overall.status === 'outage') return 'Every website is down';
	const down = sites.filter((s) => s.currentlyOnline === false || s.activeIncident).map((s) => hostOf(s.url));
	if (down.length === 0) return 'Some websites need attention';
	return down.length === 1 ? `${down[0]} is down` : `${down.length} websites are down`;
}

function SiteState({ online, statusCode }: { online: boolean | null; statusCode: number | null }) {
	if (online === null) return <p className="state">No checks yet</p>;
	const code = statusCode ? `, HTTP ${statusCode}` : '';
	return <p className={`state ${online ? 'good' : 'bad'}`}>{online ? `Up${code}` : `Down${code}`}</p>;
}

function Figure({ label, value }: { label: string; value: string }) {
	return (
		<div>
			<dt>{label}</dt>
			<dd>{value}</dd>
		</div>
	);
}

const COLLAPSED_ROWS = 6;

/** Ruled table that shows the latest rows first and the rest on request. */
function Table({ head, children }: { head: string[]; children: ReactNode[] }) {
	const [all, setAll] = useState(false);
	return (
		<>
			<div className="table-scroll">
				<table>
					<thead>
						<tr>
							{head.map((h) => (
								<th scope="col" key={h}>
									{h}
								</th>
							))}
						</tr>
					</thead>
					<tbody>{all ? children : children.slice(0, COLLAPSED_ROWS)}</tbody>
				</table>
			</div>
			{children.length > COLLAPSED_ROWS && (
				<button className="text-button" onClick={() => setAll(!all)}>
					{all ? 'Show fewer' : `Show all ${children.length}`}
				</button>
			)}
		</>
	);
}
