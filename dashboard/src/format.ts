export function formatDuration(ms: number | null | undefined): string {
	if (ms === null || ms === undefined) return '—';
	const s = Math.floor(ms / 1000);
	const d = Math.floor(s / 86400);
	const h = Math.floor((s % 86400) / 3600);
	const m = Math.floor((s % 3600) / 60);
	if (d > 0) return `${d}d ${h}h`;
	if (h > 0) return `${h}h ${m}m`;
	if (m > 0) return `${m}m ${s % 60}s`;
	return `${s}s`;
}

export function formatPercent(value: number | null | undefined): string {
	return value === null || value === undefined ? '—' : `${value.toFixed(value === 100 ? 0 : 2)}%`;
}

export function formatMs(value: number | null | undefined): string {
	return value === null || value === undefined ? '—' : `${Math.round(value).toLocaleString()} ms`;
}

export function formatTime(iso: string | null | undefined): string {
	if (!iso) return '—';
	return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Time only, for points within the last few hours. */
export function formatClock(iso: string): string {
	return new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

const FAILURES: Record<string, string> = { timeout: 'Timed out', network_error: 'Could not connect', http_error: 'Error response' };

export function describeFailure(statusCode?: number | null, reason?: string): string {
	if (statusCode) return `HTTP ${statusCode}`;
	return (reason && FAILURES[reason]) || 'Unknown';
}

export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
	if (!iso) return 'never';
	const diff = now - new Date(iso).getTime();
	if (diff < 60_000) return 'just now';
	return `${formatDuration(diff)} ago`;
}

export function hostOf(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, '');
	} catch {
		return url;
	}
}
