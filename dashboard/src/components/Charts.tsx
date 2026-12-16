import { useId, useRef, useState } from 'react';
import { formatMs, formatTime, hostOf } from '../format';

type Point = { t: string; rt: number; ok: boolean };

/**
 * Response-time line for one site (one series → no legend; the card title names it).
 * Successful checks form the line; failed checks are drawn as status-critical markers on the baseline.
 * Hover shows a crosshair and a tooltip for the nearest check.
 */
export function ResponseChart({ points, label }: { points: Point[]; label: string }) {
	const [hover, setHover] = useState<number | null>(null);
	const ref = useRef<SVGSVGElement>(null);
	const titleId = useId();
	const W = 320;
	const H = 96;
	const PAD = { l: 34, r: 6, t: 8, b: 14 };

	if (points.length < 2) {
		return <div className="chart-empty">Not enough checks yet</div>;
	}

	const okTimes = points.filter((p) => p.ok).map((p) => p.rt);
	const maxRt = Math.max(100, ...okTimes);
	const yMax = niceCeil(maxRt);
	const x = (i: number) => PAD.l + (i / (points.length - 1)) * (W - PAD.l - PAD.r);
	const y = (rt: number) => PAD.t + (1 - Math.min(rt, yMax) / yMax) * (H - PAD.t - PAD.b);

	// Break the line at failed checks so an outage reads as a gap, not as a fast response.
	const segments: string[] = [];
	let current = '';
	points.forEach((p, i) => {
		if (!p.ok) {
			if (current) segments.push(current);
			current = '';
			return;
		}
		current += `${current ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.rt).toFixed(1)}`;
	});
	if (current) segments.push(current);

	const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
		const rect = ref.current!.getBoundingClientRect();
		const px = ((e.clientX - rect.left) / rect.width) * W;
		const i = Math.round(((px - PAD.l) / (W - PAD.l - PAD.r)) * (points.length - 1));
		setHover(Math.max(0, Math.min(points.length - 1, i)));
	};

	const hp = hover !== null ? points[hover] : null;
	const tipLeft = hover !== null ? (x(hover) / W) * 100 : 0;

	return (
		<div className="chart">
			<svg
				ref={ref}
				viewBox={`0 0 ${W} ${H}`}
				role="img"
				aria-labelledby={titleId}
				onMouseMove={onMove}
				onMouseLeave={() => setHover(null)}
			>
				<title id={titleId}>{`Response time for ${label}, last ${points.length} checks`}</title>
				{[0, 0.5, 1].map((f) => (
					<g key={f}>
						<line className="grid" x1={PAD.l} x2={W - PAD.r} y1={y(yMax * f)} y2={y(yMax * f)} />
						<text className="axis" x={PAD.l - 4} y={y(yMax * f) + 3} textAnchor="end">
							{yMax * f >= 1000 ? `${(yMax * f) / 1000}s` : `${yMax * f}`}
						</text>
					</g>
				))}
				{segments.map((d, i) => (
					<path key={i} className="line" d={d} />
				))}
				{points.map((p, i) =>
					p.ok ? null : <rect key={i} className="fail-mark" x={x(i) - 2} y={H - PAD.b - 6} width={4} height={8} rx={1} />,
				)}
				{hp && hover !== null && (
					<>
						<line className="crosshair" x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={H - PAD.b} />
						{hp.ok && <circle className="dot" cx={x(hover)} cy={y(hp.rt)} r={4} />}
					</>
				)}
				<text className="axis" x={PAD.l} y={H - 2}>
					{formatTime(points[0].t)}
				</text>
				<text className="axis" x={W - PAD.r} y={H - 2} textAnchor="end">
					{formatTime(points[points.length - 1].t)}
				</text>
			</svg>
			{hp && (
				<div className="tooltip" style={{ left: `${tipLeft}%` }}>
					<strong>{hp.ok ? formatMs(hp.rt) : 'Failed check'}</strong>
					<span>{formatTime(hp.t)}</span>
				</div>
			)}
		</div>
	);
}

/** Horizontal bars: total downtime per website (single measure → single hue). */
export function DowntimeBars({ rows }: { rows: { url: string; totalDowntimeMs: number; incidents: number }[] }) {
	const [hover, setHover] = useState<string | null>(null);
	if (rows.length === 0) return <p className="muted">No downtime recorded.</p>;
	const max = Math.max(...rows.map((r) => r.totalDowntimeMs), 1);
	return (
		<ul className="bars" aria-label="Total downtime per website">
			{rows.map((r) => (
				<li key={r.url} onMouseEnter={() => setHover(r.url)} onMouseLeave={() => setHover(null)}>
					<span className="bar-label" title={r.url}>
						{hostOf(r.url)}
					</span>
					<span className="bar-track">
						<span className="bar-fill" style={{ width: `${Math.max(1.5, (r.totalDowntimeMs / max) * 100)}%` }} />
					</span>
					<span className="bar-value">
						{formatDowntime(r.totalDowntimeMs)}
						{hover === r.url && <span className="muted"> · {r.incidents} incident{r.incidents === 1 ? '' : 's'}</span>}
					</span>
				</li>
			))}
		</ul>
	);
}

/** Uptime strip: one cell per check, oldest → newest. Status color + tooltip text, never color alone. */
export function CheckStrip({ points }: { points: Point[] }) {
	if (points.length === 0) return null;
	return (
		<div className="strip" aria-hidden="true">
			{points.map((p, i) => (
				<span key={i} className={p.ok ? 'cell ok' : 'cell fail'} title={`${formatTime(p.t)} — ${p.ok ? `up, ${p.rt} ms` : 'down'}`} />
			))}
		</div>
	);
}

function formatDowntime(ms: number) {
	const m = Math.round(ms / 60000);
	if (m < 1) return `${Math.round(ms / 1000)}s`;
	if (m < 60) return `${m}m`;
	return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function niceCeil(v: number): number {
	const steps = [100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000];
	return steps.find((s) => s >= v) ?? Math.ceil(v / 1000) * 1000;
}
