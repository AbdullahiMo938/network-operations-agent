// Public (no token) chat: private per-browser histories and message limits.
// Pure functions; the Durable Object instance named "public-chat" persists the result.

import type { ChatTurn, VisitorState } from '../types';

const DAY_MS = 24 * 60 * 60 * 1000;

// Workers AI includes 10,000 free neurons a day. A long visitor message costs roughly 130
// (2048 output tokens plus context), so `perDay` keeps public use within that allowance.
export const VISITOR_LIMITS = {
	perDay: 75,
	perVisitorPerDay: 15,
	perVisitorPerMinute: 5,
	maxOutputTokens: 2048,
	turns: 20,
	turnChars: 2000,
	sessions: 100,
	retentionMs: 7 * DAY_MS,
} as const;

export const EMPTY_VISITORS: VisitorState = { day: '', total: 0, usage: {}, sessions: {} };

export type QuotaDecision = { allowed: true } | { allowed: false; reason: string };

/** Count one message against the limits. A refused message changes nothing. */
export function takeQuota(state: VisitorState, visitor: string, now: number): { state: VisitorState; decision: QuotaDecision } {
	const day = new Date(now).toISOString().slice(0, 10);
	const today = state.day === day ? state : { ...state, day, total: 0, usage: {} };
	const times = today.usage[visitor] ?? [];
	const refuse = (reason: string) => ({ state, decision: { allowed: false as const, reason } });

	if (times.filter((t) => now - t < 60_000).length >= VISITOR_LIMITS.perVisitorPerMinute) return refuse('You are sending messages too quickly. Try again in a minute.');
	if (times.length >= VISITOR_LIMITS.perVisitorPerDay) return refuse(`You have reached the demo limit of ${VISITOR_LIMITS.perVisitorPerDay} messages a day. It resets at midnight UTC.`);
	if (today.total >= VISITOR_LIMITS.perDay) return refuse('The demo chat has reached its daily limit. It resets at midnight UTC.');

	return {
		state: { ...today, total: today.total + 1, usage: { ...today.usage, [visitor]: [...times, now] } },
		decision: { allowed: true },
	};
}

export function visitorHistory(state: VisitorState, session: string, now: number): ChatTurn[] {
	const found = state.sessions[session];
	return found && now - found.updatedAt < VISITOR_LIMITS.retentionMs ? found.turns : [];
}

/** Save turns, dropping expired sessions and, beyond the cap, the least recently used ones. */
export function appendVisitorTurns(state: VisitorState, session: string, turns: ChatTurn[], now: number): VisitorState {
	const capped = turns.map((t) => ({ ...t, content: t.content.slice(0, VISITOR_LIMITS.turnChars) }));
	const updated = { updatedAt: now, turns: [...visitorHistory(state, session, now), ...capped].slice(-VISITOR_LIMITS.turns) };
	const others = Object.entries(state.sessions)
		.filter(([id, s]) => id !== session && now - s.updatedAt < VISITOR_LIMITS.retentionMs)
		.sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
		.slice(0, VISITOR_LIMITS.sessions - 1);
	return { ...state, sessions: Object.fromEntries([[session, updated], ...others]) };
}

export function clearVisitorSession(state: VisitorState, session: string): VisitorState {
	const { [session]: _removed, ...sessions } = state.sessions;
	return { ...state, sessions };
}

/** IPv6 users usually control a whole /64, so count by that prefix rather than by address. */
export function ipGroup(ip: string): string {
	if (!ip.includes(':')) return ip;
	const [head, tail] = ip.toLowerCase().split('::');
	const left = head ? head.split(':') : [];
	const right = tail ? tail.split(':') : [];
	const full = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
	return full.slice(0, 4).map((part) => part.replace(/^0+(?=.)/, '')).join(':');
}

/** A salted, daily-changing hash, so raw IP addresses are never stored. */
export async function visitorKey(ip: string, salt: string, now: number): Promise<string> {
	const day = new Date(now).toISOString().slice(0, 10);
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${day}|${salt}|${ipGroup(ip)}`));
	return [...new Uint8Array(digest).slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
