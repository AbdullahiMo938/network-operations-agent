// Pure state transitions for the NetworkOperationsAgent Durable Object.
// The Agent class only calls these and persists the result, so all incident logic is unit-testable.

import type { AgentState, ChatTurn, CheckResult, CheckTransition, Incident, Investigation, NotificationRecord } from '../types';

// Agent state is stored as one JSON value, so every list is capped to keep it well under storage limits.
export const LIMITS = {
	checks: 1500, // ~5 days of 3 sites every 5 minutes
	incidents: 300,
	notifications: 100,
	investigations: 15,
	investigationMessages: 12,
	chatTurns: 40,
	chatTurnChars: 4000,
} as const;

export const INITIAL_STATE: AgentState = {
	status: 'Online',
	incidentsHandled: 0,
	activeIncidents: [],
	incidentHistory: [],
	recentChecks: [],
	notifications: [],
	investigations: [],
	chat: [],
};

export function incidentId(url: string, startedAt: string): string {
	const host = (() => {
		try {
			return new URL(url).hostname;
		} catch {
			return 'site';
		}
	})();
	return `inc-${new Date(startedAt).getTime()}-${host.replace(/[^a-z0-9]+/gi, '-')}`;
}

export function normaliseIncident(incident: Incident): Incident {
	return incident.id ? incident : { ...incident, id: incidentId(incident.url, incident.startedAt) };
}

/** Fill in fields that older stored state may be missing. */
export function normaliseState(state: Partial<AgentState> | undefined | null): AgentState {
	const s = { ...INITIAL_STATE, ...(state ?? {}) };
	return {
		...s,
		activeIncidents: s.activeIncidents ?? [],
		incidentHistory: (s.incidentHistory ?? []).map(normaliseIncident),
		recentChecks: s.recentChecks ?? [],
		notifications: s.notifications ?? [],
		investigations: s.investigations ?? [],
		chat: s.chat ?? [],
	};
}

export function applyCheck(state: AgentState, check: CheckResult): AgentState {
	return { ...state, recentChecks: [check, ...state.recentChecks].slice(0, LIMITS.checks) };
}

/** Opens an incident unless one is already active for this URL (duplicate prevention). */
export function openIncident(state: AgentState, check: Pick<CheckResult, 'url' | 'checkedAt' | 'statusCode' | 'failureReason'>): { state: AgentState; incident: Incident | null } {
	if (state.activeIncidents.includes(check.url)) return { state, incident: null };

	const incident: Incident = {
		id: incidentId(check.url, check.checkedAt),
		url: check.url,
		startedAt: check.checkedAt,
		resolvedAt: null,
		status: 'active',
		statusCode: check.statusCode,
		...(check.failureReason ? { failureReason: check.failureReason } : {}),
	};
	return {
		incident,
		state: {
			...state,
			incidentsHandled: state.incidentsHandled + 1,
			activeIncidents: [...state.activeIncidents, check.url],
			incidentHistory: [...state.incidentHistory, incident].slice(-LIMITS.incidents),
		},
	};
}

/** Resolves the active incident for a URL. Returns incident=null when nothing was active. */
export function resolveIncident(state: AgentState, url: string, resolvedAt: string): { state: AgentState; incident: Incident | null } {
	if (!state.activeIncidents.includes(url)) return { state, incident: null };

	let resolved: Incident | null = null;
	const incidentHistory = state.incidentHistory.map((incident) => {
		if (incident.url === url && incident.status === 'active') {
			resolved = { ...incident, resolvedAt, status: 'resolved' };
			return resolved;
		}
		return incident;
	});
	return {
		incident: resolved,
		state: { ...state, activeIncidents: state.activeIncidents.filter((u) => u !== url), incidentHistory },
	};
}

/** Record a check and apply the resulting incident transition in a single step. */
export function processCheck(state: AgentState, check: CheckResult): { state: AgentState } & CheckTransition {
	const withCheck = applyCheck(state, check);
	if (!check.online) {
		const { state: next, incident } = openIncident(withCheck, check);
		return { state: next, transition: incident ? 'opened' : 'none', incident };
	}
	const { state: next, incident } = resolveIncident(withCheck, check.url, check.checkedAt);
	return { state: next, transition: incident ? 'resolved' : 'none', incident };
}

export function applyNotification(state: AgentState, notification: NotificationRecord): AgentState {
	return { ...state, notifications: [notification, ...state.notifications].slice(0, LIMITS.notifications) };
}

/** Remember chat turns, keeping only the most recent ones. */
export function appendChat(state: AgentState, turns: ChatTurn[]): AgentState {
	const capped = turns.map((t) => ({ ...t, content: t.content.slice(0, LIMITS.chatTurnChars) }));
	return { ...state, chat: [...(state.chat ?? []), ...capped].slice(-LIMITS.chatTurns) };
}

export function clearChat(state: AgentState): AgentState {
	return { ...state, chat: [] };
}

export function upsertInvestigation(state: AgentState, investigation: Investigation): AgentState {
	const trimmed: Investigation = { ...investigation, messages: investigation.messages.slice(-LIMITS.investigationMessages) };
	const others = (state.investigations ?? []).filter((i) => i.id !== investigation.id);
	return { ...state, investigations: [trimmed, ...others].slice(0, LIMITS.investigations) };
}
