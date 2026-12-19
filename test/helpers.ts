import type { AgentState, ChatTurn, CheckResult, Investigation, NotificationRecord } from '../src/types';
import type { AgentStore, VisitorStore } from '../src/router';
import { EMPTY_VISITORS, appendVisitorTurns, clearVisitorSession, takeQuota, visitorHistory } from '../src/lib/visitors';
import { INITIAL_STATE, appendChat, applyCheck, applyNotification, clearChat, normaliseState, processCheck, resolveIncident, upsertInvestigation } from '../src/lib/state';
import { createLogger } from '../src/lib/logger';

/** In-memory stand-in for the NetworkOperationsAgent Durable Object, using the same pure reducers. */
export function createMemoryStore(initial: Partial<AgentState> = {}) {
	let state = normaliseState({ ...INITIAL_STATE, ...initial });
	const store: AgentStore & { state: () => AgentState } = {
		state: () => state,
		async getState() {
			return state;
		},
		async processCheck(check: CheckResult) {
			const r = processCheck(state, check);
			state = r.state;
			return { transition: r.transition, incident: r.incident };
		},
		async recordCheck(check: CheckResult) {
			state = applyCheck(state, check);
		},
		async resolveIncident(url: string) {
			const r = resolveIncident(state, url, new Date().toISOString());
			state = r.state;
			return r.incident;
		},
		async recordNotification(n: NotificationRecord) {
			state = applyNotification(state, n);
		},
		async saveInvestigation(inv: Investigation) {
			state = upsertInvestigation(state, inv);
		},
		async getInvestigation(id: string) {
			return state.investigations?.find((i) => i.id === id) ?? null;
		},
		async getChat() {
			return state.chat ?? [];
		},
		async appendChat(turns: ChatTurn[]) {
			state = appendChat(state, turns);
		},
		async clearChat() {
			state = clearChat(state);
		},
	};
	return store;
}

/** In-memory stand-in for the "public-chat" instance. */
export function createVisitorStore(now: () => number) {
	let state = EMPTY_VISITORS;
	const store: VisitorStore & { state: () => typeof state } = {
		state: () => state,
		async takeVisitorQuota(visitor) {
			const r = takeQuota(state, visitor, now());
			state = r.state;
			return r.decision;
		},
		async getVisitorChat(session) {
			return visitorHistory(state, session, now());
		},
		async appendVisitorChat(session, turns) {
			state = appendVisitorTurns(state, session, turns, now());
		},
		async clearVisitorChat(session) {
			state = clearVisitorSession(state, session);
		},
	};
	return store;
}

/** Logger that records entries instead of printing them. */
export function createTestLogger() {
	const lines: Record<string, unknown>[] = [];
	const log = createLogger({}, (line) => lines.push(JSON.parse(line)));
	return { log, lines };
}

export function makeCheck(url: string, online: boolean, minutesAgo: number, extra: Partial<CheckResult> = {}, now = Date.now()): CheckResult {
	return {
		url,
		online,
		statusCode: online ? 200 : 503,
		responseTime: 150,
		checkedAt: new Date(now - minutesAgo * 60_000).toISOString(),
		...(online ? {} : { failureReason: 'http_error' as const }),
		...extra,
	};
}
