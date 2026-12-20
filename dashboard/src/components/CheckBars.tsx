import { useState } from 'react';
import { formatClock, formatMs } from '../format';

type Point = { t: string; rt: number; ok: boolean };

/** One bar per check, oldest to newest. Height is response time; a failed check is a full-height red bar. */
export function CheckBars({ points, label }: { points: Point[]; label: string }) {
	const [active, setActive] = useState<number | null>(null);
	if (points.length < 2) return <p className="bars-empty">Not enough checks to draw yet.</p>;

	const max = Math.max(...points.filter((p) => p.ok).map((p) => p.rt), 1);
	const failed = points.filter((p) => !p.ok).length;
	const p = active === null ? null : points[active];

	const pick = (e: React.PointerEvent<HTMLDivElement>) => {
		const box = e.currentTarget.getBoundingClientRect();
		const i = Math.floor(((e.clientX - box.left) / box.width) * points.length);
		setActive(Math.max(0, Math.min(points.length - 1, i)));
	};

	return (
		<figure className="checks">
			<div
				className="bars"
				role="img"
				aria-label={`Last ${points.length} checks of ${label}: slowest ${formatMs(max)}, ${failed} failed`}
				onPointerMove={pick}
				onPointerDown={pick}
				onPointerLeave={() => setActive(null)}
			>
				{points.map((point, i) => (
					<span
						key={point.t}
						className={`bar${point.ok ? '' : ' failed'}${i === active ? ' active' : ''}`}
						style={{ height: point.ok ? `${Math.max(4, (point.rt / max) * 100)}%` : '100%' }}
					/>
				))}
			</div>
			<figcaption>
				{p ? (
					<>
						<span>{formatClock(p.t)}</span>
						<strong className={p.ok ? undefined : 'bad'}>{p.ok ? formatMs(p.rt) : 'Check failed'}</strong>
					</>
				) : (
					<>
						<span>{formatClock(points[0].t)}</span>
						<span>slowest {formatMs(max)}</span>
						<span>{formatClock(points[points.length - 1].t)}</span>
					</>
				)}
			</figcaption>
		</figure>
	);
}
