import { Agent, callable } from 'agents';
import type { AgentState, CheckResult, CheckTransition, Investigation, NotificationRecord } from './types';
import { INITIAL_STATE, applyNotification, normaliseState, processCheck, upsertInvestigation } from './lib/state';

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

	async recordNotification(notification: NotificationRecord): Promise<void> {
		this.setState(applyNotification(this.current(), notification));
	}

	async saveInvestigation(investigation: Investigation): Promise<void> {
		this.setState(upsertInvestigation(this.current(), investigation));
	}

	async getInvestigation(id: string): Promise<Investigation | null> {
		return this.current().investigations?.find((i) => i.id === id) ?? null;
	}

	onRequest(): Response {
		return Response.json(this.current());
	}
}
