import { useEffect, useState } from 'react';
import { ApiError, api, tokenStore, type DashboardData, type Investigation } from '../api';
import { formatTime, hostOf } from '../format';
import { Markdown } from './Markdown';

type Props = {
	data: DashboardData;
	onChanged: () => void;
};

export function Investigations({ data, onChanged }: Props) {
	const [token, setToken] = useState(tokenStore.get());
	const [target, setTarget] = useState('');
	const [question, setQuestion] = useState('');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [selectedId, setSelectedId] = useState<string | null>(data.investigations[0]?.id ?? null);
	const [selected, setSelected] = useState<Investigation | null>(null);
	const [followUp, setFollowUp] = useState('');

	useEffect(() => {
		if (!selectedId) return setSelected(null);
		let cancelled = false;
		api
			.investigation(selectedId)
			.then((inv) => !cancelled && setSelected(inv))
			.catch(() => !cancelled && setSelected(null));
		return () => {
			cancelled = true;
		};
	}, [selectedId]);

	const handleError = (e: unknown) => {
		if (e instanceof ApiError && e.status === 401) setError('The admin token was rejected.');
		else setError(e instanceof Error ? e.message : String(e));
	};

	const saveToken = (value: string) => {
		setToken(value);
		tokenStore.set(value.trim());
	};

	const runInvestigation = async (e: React.FormEvent) => {
		e.preventDefault();
		setBusy(true);
		setError(null);
		try {
			const { investigation } = await api.investigate({ url: target || undefined, question: question.trim() || undefined });
			setSelected(investigation);
			setSelectedId(investigation.id);
			setQuestion('');
			onChanged();
		} catch (err) {
			handleError(err);
		} finally {
			setBusy(false);
		}
	};

	const askFollowUp = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!selected || !followUp.trim()) return;
		setBusy(true);
		setError(null);
		try {
			const { messages } = await api.followUp(selected.id, followUp.trim());
			setSelected({ ...selected, messages });
			setFollowUp('');
		} catch (err) {
			handleError(err);
		} finally {
			setBusy(false);
		}
	};

	const hasToken = token.trim().length > 0;

	return (
		<div className="investigations">
			<div className="inv-side">
				<form className="inv-form" onSubmit={runInvestigation}>
					<label>
						Admin token
						<input
							type="password"
							autoComplete="off"
							value={token}
							onChange={(e) => saveToken(e.target.value)}
							placeholder="Required to run AI investigations"
						/>
					</label>
					<label>
						Website
						<select value={target} onChange={(e) => setTarget(e.target.value)}>
							<option value="">All monitored websites</option>
							{data.sites.map((s) => (
								<option key={s.url} value={s.url}>
									{hostOf(s.url)}
								</option>
							))}
						</select>
					</label>
					<label>
						Question (optional)
						<input value={question} maxLength={1000} onChange={(e) => setQuestion(e.target.value)} placeholder="Why has response time increased?" />
					</label>
					<button type="submit" disabled={!hasToken || busy}>
						{busy ? 'Investigating…' : 'Run investigation'}
					</button>
				</form>

				<h3>Previous investigations</h3>
				{data.investigations.length === 0 ? (
					<p className="muted">None yet.</p>
				) : (
					<ul className="inv-list">
						{data.investigations.map((inv) => (
							<li key={inv.id}>
								<button className={inv.id === selectedId ? 'link active' : 'link'} onClick={() => setSelectedId(inv.id)}>
									<span>{inv.question}</span>
									<small>
										{formatTime(inv.createdAt)} · {inv.target ? hostOf(inv.target) : 'all sites'}
									</small>
								</button>
							</li>
						))}
					</ul>
				)}
			</div>

			<div className="inv-main">
				{error && (
					<p className="error" role="alert">
						⚠ {error}
					</p>
				)}
				{!selected ? (
					<p className="muted">Run an investigation to analyse response-time anomalies, repeated failures and likely outage causes.</p>
				) : (
					<article>
						<header className="inv-header">
							<h3>{selected.question}</h3>
							<small className="muted">
								{formatTime(selected.createdAt)} · {selected.target ? hostOf(selected.target) : 'all sites'} ·{' '}
								{selected.aiGenerated ? 'AI summary' : 'automated summary (AI unavailable)'}
							</small>
						</header>
						<div className="summary">
							<Markdown text={selected.summary} />
						</div>

						<Findings inv={selected} />

						<h4>Follow-up</h4>
						<div className="chat">
							{selected.messages.map((m, i) => (
								<div key={i} className={`msg ${m.role}`}>
									<span className="who">{m.role === 'user' ? 'You' : 'Agent'}</span>
									{m.role === 'assistant' ? <Markdown text={m.content} /> : <p>{m.content}</p>}
								</div>
							))}
						</div>
						<form className="follow-form" onSubmit={askFollowUp}>
							<input
								value={followUp}
								maxLength={1000}
								onChange={(e) => setFollowUp(e.target.value)}
								placeholder={hasToken ? 'Ask a follow-up question…' : 'Enter the admin token to ask follow-ups'}
								disabled={!hasToken || busy}
							/>
							<button type="submit" disabled={!hasToken || busy || !followUp.trim()}>
								Ask
							</button>
						</form>
					</article>
				)}
			</div>
		</div>
	);
}

function Findings({ inv }: { inv: Investigation }) {
	const f = inv.findings;
	return (
		<details className="findings">
			<summary>
				Evidence: {f.checksAnalysed} checks · {f.incidentHistory.totalIncidents} incidents · {f.potentialCauses.length} possible causes
			</summary>
			{f.potentialCauses.length > 0 && (
				<>
					<h5>Potential causes</h5>
					<ul>
						{f.potentialCauses.map((c, i) => (
							<li key={i}>
								<strong>{c.url === '*' ? 'All sites' : hostOf(c.url)}</strong> — {c.cause}{' '}
								<span className={`conf ${c.confidence}`}>{c.confidence} confidence</span>
								<br />
								<small className="muted">{c.evidence}</small>
								<ol>
									{c.recommendations.map((r, j) => (
										<li key={j}>{r}</li>
									))}
								</ol>
							</li>
						))}
					</ul>
				</>
			)}
			{f.responseTimeAnomalies.length > 0 && (
				<>
					<h5>Response-time patterns</h5>
					<ul>
						{f.responseTimeAnomalies.map((a) => (
							<li key={a.url}>
								{hostOf(a.url)}: {a.trend}, recent {a.recentAverageMs} ms vs baseline {a.baselineMs} ms ({a.changePercent > 0 ? '+' : ''}
								{a.changePercent}%), {a.spikes.length} spike(s)
							</li>
						))}
					</ul>
				</>
			)}
			{f.repeatedFailures.length > 0 && (
				<>
					<h5>Repeated failures</h5>
					<ul>
						{f.repeatedFailures.map((r) => (
							<li key={r.url}>
								{hostOf(r.url)}: {r.incidentsInWindow} incident(s) in {r.windowHours}h, {r.consecutiveFailures} consecutive failure(s), {r.recentFailureRate}% of
								recent checks failed{r.flapping ? ' — flapping' : ''}
							</li>
						))}
					</ul>
				</>
			)}
			{f.incidentSummaries.length > 0 && (
				<>
					<h5>Incident summaries</h5>
					<ul>
						{f.incidentSummaries.map((s, i) => (
							<li key={i}>{s}</li>
						))}
					</ul>
				</>
			)}
		</details>
	);
}
