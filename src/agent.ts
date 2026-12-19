import { Agent, callable } from 'agents';
import type { AgentState, ChatTurn, CheckResult, CheckTransition, Incident, Investigation, NotificationRecord } from './types';
import { EMPTY_VISITORS, appendVisitorTurns, clearVisitorSession, takeQuota, visitorHistory, type QuotaDecision } from './lib/visitors';
import { INITIAL_STATE, appendChat, applyCheck, applyNotification, clearChat, normaliseState, processCheck, resolveIncident, upsertInvestigation } from './lib/state';

/**
 * Persistent monitoring state (the Durable Object instance named "network-ops").
 * A second instance, "public-chat", only holds visitor chats, keeping public traffic away from monitoring.
 * All transitions are pure functions in lib/state.ts; this class just persists them.
 * Durable Objects process one request at a time, so read-modify-write here cannot race.
 */
export class NetworkOperationsAgent extends Agent<Env, AgentState> {
	initialState: AgentState = INITIAL_STATE;

	private current(): AgentState {
		return normaliseState(this.state);
	}

	@callable()
	async getState(): Promise<AgentState> {
		return this.current();
	}

	/** Kept for backwards compatibility with earlier milestones. */
	@callable()
	getStatus(): AgentState {
		return this.current();
	}

	async processCheck(check: CheckResult): Promise<CheckTransition> {
		const { state, transition, incident } = processCheck(this.current(), check);
		this.setState(state);
		return { transition, incident };
	}

	/** On-demand checks: recorded, but incidents are left to the monitoring cycle. */
	async recordCheck(check: CheckResult): Promise<void> {
		this.setState(applyCheck(this.current(), check));
	}

	/** Operator-initiated resolution, e.g. for a site that is no longer monitored. */
	async resolveIncident(url: string): Promise<Incident | null> {
		const { state, incident } = resolveIncident(this.current(), url, new Date().toISOString());
		if (incident) this.setState(state);
		return incident;
	}

	async recordNotification(notification: NotificationRecord): Promise<void> {
		this.setState(applyNotification(this.current(), notification));
	}

	async saveInvestigation(investigation: Investigation): Promise<void> {
		this.setState(upsertInvestigation(this.current(), investigation));
	}

	async getInvestigation(id: string): Promise<Investigation | null> {
		return this.current().investigations?.find((i) => i.id === id) ?? null;
	}

	// ---- Chat memory: questions asked through /ask and the agent's answers ----

	async getChat(): Promise<ChatTurn[]> {
		return this.current().chat ?? [];
	}

	async appendChat(turns: ChatTurn[]): Promise<void> {
		this.setState(appendChat(this.current(), turns));
	}

	async clearChat(): Promise<void> {
		this.setState(clearChat(this.current()));
	}

	// ---- Public chat (the "public-chat" instance) ----

	async takeVisitorQuota(visitor: string): Promise<QuotaDecision> {
		const { state, decision } = takeQuota(this.visitors(), visitor, Date.now());
		if (decision.allowed) this.setState({ ...this.current(), visitors: state });
		return decision;
	}

	async getVisitorChat(session: string): Promise<ChatTurn[]> {
		return visitorHistory(this.visitors(), session, Date.now());
	}

	async appendVisitorChat(session: string, turns: ChatTurn[]): Promise<void> {
		this.setState({ ...this.current(), visitors: appendVisitorTurns(this.visitors(), session, turns, Date.now()) });
	}

	async clearVisitorChat(session: string): Promise<void> {
		this.setState({ ...this.current(), visitors: clearVisitorSession(this.visitors(), session) });
	}

	private visitors() {
		return this.current().visitors ?? EMPTY_VISITORS;
	}

	onRequest(): Response {
		return Response.json(this.current());
	}
}
