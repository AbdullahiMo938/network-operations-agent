import { Agent, callable } from 'agents';
import type { AgentState, ChatTurn, CheckResult, CheckTransition, Incident, Investigation, NotificationRecord } from './types';
import { INITIAL_STATE, appendChat, applyNotification, clearChat, normaliseState, processCheck, resolveIncident, upsertInvestigation } from './lib/state';

/**
 * Persistent monitoring state (one Durable Object instance named "network-ops").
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

	onRequest(): Response {
		return Response.json(this.current());
	}
}
