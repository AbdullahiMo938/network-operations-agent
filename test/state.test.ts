import { describe, expect, it } from 'vitest';
import { INITIAL_STATE, LIMITS, normaliseState, openIncident, processCheck, resolveIncident, upsertInvestigation } from '../src/lib/state';
import type { Investigation } from '../src/types';
import { makeCheck } from './helpers';

const URL = 'https://example.com';

describe('incident creation', () => {
	it('opens an incident with id, timestamps and failure details when a site goes down', () => {
		const check = makeCheck(URL, false, 0, { statusCode: 502 });
		const r = processCheck(INITIAL_STATE, check);

		expect(r.transition).toBe('opened');
		expect(r.incident).toMatchObject({ url: URL, status: 'active', resolvedAt: null, startedAt: check.checkedAt, statusCode: 502 });
		expect(r.incident?.id).toMatch(/^inc-\d+-example-com$/);
		expect(r.state.activeIncidents).toEqual([URL]);
		expect(r.state.incidentsHandled).toBe(1);
		expect(r.state.recentChecks[0]).toEqual(check);
	});

	it('does not create a duplicate incident while one is already active', () => {
		let state = processCheck(INITIAL_STATE, makeCheck(URL, false, 10)).state;
		const second = processCheck(state, makeCheck(URL, false, 5));
		state = second.state;

		expect(second.transition).toBe('none');
		expect(second.incident).toBeNull();
		expect(state.incidentHistory).toHaveLength(1);
		expect(state.incidentsHandled).toBe(1);
		expect(state.recentChecks).toHaveLength(2); // checks are still recorded
	});

	it('openIncident is a no-op for an already-active URL', () => {
		const { state } = openIncident(INITIAL_STATE, makeCheck(URL, false, 0));
		const again = openIncident(state, makeCheck(URL, false, 0));
		expect(again.incident).toBeNull();
		expect(again.state).toBe(state);
	});
});

describe('incident recovery', () => {
	it('resolves the active incident when the site comes back', () => {
		const down = processCheck(INITIAL_STATE, makeCheck(URL, false, 10));
		const upCheck = makeCheck(URL, true, 0);
		const up = processCheck(down.state, upCheck);

		expect(up.transition).toBe('resolved');
		expect(up.incident).toMatchObject({ status: 'resolved', resolvedAt: upCheck.checkedAt });
		expect(up.state.activeIncidents).toEqual([]);
		expect(up.state.incidentHistory[0].status).toBe('resolved');
	});

	it('does nothing when a healthy site stays healthy', () => {
		const r = processCheck(INITIAL_STATE, makeCheck(URL, true, 0));
		expect(r.transition).toBe('none');
		expect(r.state.incidentHistory).toHaveLength(0);
	});

	it('only resolves the incident for the recovering site', () => {
		let state = processCheck(INITIAL_STATE, makeCheck(URL, false, 10)).state;
		state = processCheck(state, makeCheck('https://other.com', false, 10)).state;
		state = processCheck(state, makeCheck(URL, true, 0)).state;
		expect(state.activeIncidents).toEqual(['https://other.com']);
	});

	it('opens a fresh incident if the site goes down again after recovering', () => {
		let state = processCheck(INITIAL_STATE, makeCheck(URL, false, 20)).state;
		state = processCheck(state, makeCheck(URL, true, 10)).state;
		const again = processCheck(state, makeCheck(URL, false, 0));
		expect(again.transition).toBe('opened');
		expect(again.state.incidentHistory).toHaveLength(2);
	});

	it('resolveIncident returns null when nothing is active', () => {
		expect(resolveIncident(INITIAL_STATE, URL, new Date().toISOString()).incident).toBeNull();
	});
});

describe('state limits and migration', () => {
	it('caps stored checks', () => {
		let state = INITIAL_STATE;
		for (let i = 0; i < LIMITS.checks + 20; i++) state = processCheck(state, makeCheck(URL, true, i)).state;
		expect(state.recentChecks).toHaveLength(LIMITS.checks);
	});

	it('fills in missing fields and incident ids from older stored state', () => {
		const old = {
			status: 'Online',
			incidentsHandled: 1,
			activeIncidents: [URL],
			incidentHistory: [{ url: URL, startedAt: '2026-01-01T00:00:00.000Z', resolvedAt: null, status: 'active' as const }],
		};
		const s = normaliseState(old);
		expect(s.recentChecks).toEqual([]);
		expect(s.notifications).toEqual([]);
		expect(s.investigations).toEqual([]);
		expect(s.incidentHistory[0].id).toBe(`inc-${Date.parse('2026-01-01T00:00:00.000Z')}-example-com`);
		expect(normaliseState(undefined)).toEqual(INITIAL_STATE);
	});

	it('keeps the newest investigations and trims follow-up messages', () => {
		let state = INITIAL_STATE;
		const inv = (id: string, messages = 0): Investigation => ({
			id,
			createdAt: '',
			target: null,
			question: 'q',
			summary: 's',
			aiGenerated: false,
			findings: {} as Investigation['findings'],
			messages: Array.from({ length: messages }, (_, i) => ({ role: 'user' as const, content: String(i), at: '' })),
		});
		for (let i = 0; i < LIMITS.investigations + 3; i++) state = upsertInvestigation(state, inv(`inv-${i}`));
		expect(state.investigations).toHaveLength(LIMITS.investigations);
		expect(state.investigations?.[0].id).toBe(`inv-${LIMITS.investigations + 2}`);

		state = upsertInvestigation(state, inv('inv-big', 30));
		expect(state.investigations?.[0].messages).toHaveLength(LIMITS.investigationMessages);
		expect(state.investigations?.[0].messages.at(-1)?.content).toBe('29');
	});
});
