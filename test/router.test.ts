import { describe, expect, it, vi } from 'vitest';
import { detectIntent, extractUrl, handleRequest, type AppEnv } from '../src/router';
import { runMonitoringCycle } from '../src/lib/monitoring';
import { MAX_BODY_BYTES } from '../src/lib/validation';
import { LIMITS } from '../src/lib/state';
import { VISITOR_LIMITS, ipGroup } from '../src/lib/visitors';
import { createVisitorStore, createMemoryStore, createTestLogger, makeCheck } from './helpers';

const TOKEN = 'test-admin-token-0123456789abcdef';
const WEBHOOK = 'https://discord.com/api/webhooks/1/abc';

function setup(opts: { ai?: (input: unknown) => Promise<unknown>; env?: Partial<AppEnv> } = {}) {
	const store = createMemoryStore();
	const clock = { now: Date.UTC(2026, 11, 19, 12) };
	const visitors = createVisitorStore(() => clock.now);
	const { log, lines } = createTestLogger();
	const aiRun = vi.fn(async (_model: string, input: unknown) =>
		opts.ai ? opts.ai(input) : { choices: [{ message: { content: 'AI says: all good.' } }] },
	);
	const env: AppEnv = {
		AI: { run: aiRun },
		ADMIN_API_TOKEN: TOKEN,
		DISCORD_WEBHOOK_URL: WEBHOOK,
		MONITORED_URLS: 'https://a.com,https://b.com',
		...opts.env,
	};
	const check = vi.fn(async () => ({ online: true, statusCode: 200, responseTime: 42 }));
	const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
	const call = (path: string, init: RequestInit & { auth?: boolean; json?: unknown } = {}) => {
		const headers = new Headers(init.headers);
		if (init.auth !== false && init.method && init.method !== 'GET') headers.set('authorization', `Bearer ${TOKEN}`);
		if (init.json !== undefined) headers.set('content-type', 'application/json');
		return handleRequest(new Request(`https://noa.test${path}`, { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body }), env, {
			getStore: () => store,
			getVisitorStore: () => visitors,
			now: () => clock.now,
			check,
			fetchImpl: fetchImpl as unknown as typeof fetch,
			log,
		});
	};
	return { store, visitors, clock, env, aiRun, check, fetchImpl, call, lines };
}

describe('public read-only endpoints', () => {
	it('GET /api/health', async () => {
		const res = await setup().call('/api/health');
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ ok: true });
		expect(res.headers.get('x-request-id')).toBeTruthy();
		expect(res.headers.get('cache-control')).toBe('no-store');
	});

	it('GET /api/dashboard needs no token and lists monitored sites', async () => {
		const t = setup();
		await t.store.processCheck(makeCheck('https://a.com', false, 1));
		const res = await t.call('/api/dashboard');
		const body = (await res.json()) as { overall: { status: string }; sites: { url: string }[] };
		expect(res.status).toBe(200);
		expect(body.sites.map((s) => s.url)).toEqual(['https://a.com', 'https://b.com']);
		expect(body.overall.status).toBe('outage');
	});

	it('does not expose secrets in the dashboard payload', async () => {
		const text = await (await setup().call('/api/dashboard')).text();
		expect(text).not.toContain(TOKEN);
		expect(text).not.toContain('webhooks');
	});

	it('returns 404 for an unknown investigation and 400 for a malformed id', async () => {
		const t = setup();
		expect((await t.call('/api/investigations/inv-doesnotexist')).status).toBe(404);
		expect((await t.call('/api/investigations/..%2F..%2Fetc')).status).toBe(400);
	});
});

describe('protected endpoints', () => {
	it.each(['/api/check', '/api/incidents/resolve', '/api/investigate', '/api/monitoring/run', '/api/admin/test-discord', '/ask', '/agents/network-operations-agent/network-ops'])(
		'%s rejects requests without a token',
		async (path) => {
			const res = await setup().call(path, { method: 'POST', auth: false, json: {} });
			expect(res.status).toBe(401);
		},
	);

	it('rejects a wrong token', async () => {
		const res = await setup().call('/api/check', { method: 'POST', auth: false, headers: { authorization: 'Bearer nope' }, json: { url: 'a.com' } });
		expect(res.status).toBe(401);
	});

	it('is disabled (503) when ADMIN_API_TOKEN is not configured', async () => {
		const res = await setup({ env: { ADMIN_API_TOKEN: undefined } }).call('/api/check', { method: 'POST', json: { url: 'a.com' } });
		expect(res.status).toBe(503);
	});
});

describe('request validation', () => {
	it('rejects a non-JSON content type with 415', async () => {
		const res = await setup().call('/api/check', { method: 'POST', body: 'url=a.com', headers: { 'content-type': 'text/plain' } });
		expect(res.status).toBe(415);
	});

	it('rejects invalid JSON with 400', async () => {
		const res = await setup().call('/api/check', { method: 'POST', body: '{bad', headers: { 'content-type': 'application/json' } });
		expect(res.status).toBe(400);
		expect(await res.json()).toMatchObject({ error: 'Request body is not valid JSON' });
	});

	it('rejects oversized bodies with 413', async () => {
		const res = await setup().call('/ask', { method: 'POST', json: { message: 'x'.repeat(MAX_BODY_BYTES + 10) } });
		expect(res.status).toBe(413);
	});

	it('rejects unknown fields, empty and over-long questions', async () => {
		const t = setup();
		expect((await t.call('/ask', { method: 'POST', json: { message: 'hi', admin: true } })).status).toBe(400);
		expect((await t.call('/ask', { method: 'POST', json: { message: '   ' } })).status).toBe(400);
		const res = await t.call('/ask', { method: 'POST', json: { message: 'x'.repeat(1001) } });
		expect(res.status).toBe(400);
		expect(((await res.json()) as { details: unknown[] }).details).toHaveLength(1);
	});

	it('refuses to check private addresses', async () => {
		const t = setup();
		const res = await t.call('/api/check', { method: 'POST', json: { url: 'http://169.254.169.254/latest/meta-data' } });
		expect(res.status).toBe(400);
		expect(t.check).not.toHaveBeenCalled();
	});

	it('returns 405 for the wrong method and 404 for unknown API routes', async () => {
		const t = setup();
		expect((await t.call('/api/dashboard', { method: 'POST' })).status).toBe(405);
		expect((await t.call('/api/check', { method: 'GET', headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(405);
		expect((await t.call('/api/nope', { method: 'POST', json: {} })).status).toBe(404);
	});
});

describe('API error handling', () => {
	it('returns a generic 500 without leaking internals and logs the error', async () => {
		const t = setup();
		t.store.getState = async () => {
			throw new Error('SQLITE_FULL: secret internal detail');
		};
		const res = await t.call('/api/dashboard');
		const body = (await res.json()) as { error: string; requestId: string };
		expect(res.status).toBe(500);
		expect(body.error).toBe('Internal server error');
		expect(JSON.stringify(body)).not.toContain('SQLITE');
		expect(t.lines.find((l) => l.event === 'http.unhandled_error')).toMatchObject({ level: 'error', requestId: body.requestId });
	});

	it('falls back to a deterministic summary when Workers AI fails', async () => {
		const t = setup({ ai: async () => Promise.reject(new Error('AI overloaded')) });
		const res = await t.call('/api/investigate', { method: 'POST', json: {} });
		const body = (await res.json()) as { investigation: { aiGenerated: boolean; summary: string } };
		expect(res.status).toBe(201);
		expect(body.investigation.aiGenerated).toBe(false);
		expect(body.investigation.summary).toContain('Analysed');
		expect(t.lines.some((l) => l.event === 'ai.failed')).toBe(true);
	});

	it('reports 502 when Discord rejects the test message, and 503 when it is not configured', async () => {
		const t = setup();
		t.fetchImpl.mockResolvedValueOnce(new Response('no', { status: 404 }));
		expect((await t.call('/api/admin/test-discord', { method: 'POST' })).status).toBe(502);
		const u = setup({ env: { DISCORD_WEBHOOK_URL: undefined } });
		expect((await u.call('/api/admin/test-discord', { method: 'POST' })).status).toBe(503);
	});
});

describe('manual incident resolution', () => {
	it('resolves an active incident, matching the URL with or without a trailing slash', async () => {
		const t = setup();
		await t.store.processCheck(makeCheck('https://google.com', false, 5, { statusCode: 429 }));
		const res = await t.call('/api/incidents/resolve', { method: 'POST', json: { url: 'https://google.com/' } });
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ success: true, incident: { url: 'https://google.com', status: 'resolved' } });
		expect(t.store.state().activeIncidents).toEqual([]);
		expect(t.fetchImpl).not.toHaveBeenCalled(); // no Discord message for a manual resolution
	});

	it('returns 404 when there is no active incident, and requires the token', async () => {
		const t = setup();
		expect((await t.call('/api/incidents/resolve', { method: 'POST', json: { url: 'https://nope.com' } })).status).toBe(404);
		expect((await t.call('/api/incidents/resolve', { method: 'POST', auth: false, json: { url: 'https://nope.com' } })).status).toBe(401);
	});
});

describe('investigations and follow-ups', () => {
	it('creates an investigation, stores it and answers follow-ups with context', async () => {
		const t = setup();
		await t.store.processCheck(makeCheck('https://a.com', false, 1, { statusCode: 503 }));

		const created = await t.call('/api/investigate', { method: 'POST', json: { url: 'a.com', question: 'Why is a.com down?' } });
		const { investigation } = (await created.json()) as { investigation: { id: string; target: string; findings: { potentialCauses: unknown[] } } };
		expect(created.status).toBe(201);
		expect(investigation.target).toBe('https://a.com/');
		expect(investigation.id).toMatch(/^inv-/);

		const prompt = JSON.stringify(t.aiRun.mock.calls[0][1]);
		expect(prompt).toContain('FINDINGS');

		const listed = (await (await t.call('/api/investigations')).json()) as { investigations: { id: string }[] };
		expect(listed.investigations[0].id).toBe(investigation.id);

		t.aiRun.mockResolvedValueOnce({ choices: [{ message: { content: 'Check the origin logs first.' } }] });
		const follow = await t.call(`/api/investigations/${investigation.id}/messages`, { method: 'POST', json: { question: 'What should I check first?' } });
		const fBody = (await follow.json()) as { answer: string; messages: unknown[] };
		expect(fBody.answer).toBe('Check the origin logs first.');
		expect(fBody.messages).toHaveLength(2);

		// The follow-up prompt includes the original findings and summary
		const followPrompt = JSON.stringify(t.aiRun.mock.calls[1][1]);
		expect(followPrompt).toContain('Why is a.com down?');
		expect(followPrompt).toContain('What should I check first?');

		const full = (await (await t.call(`/api/investigations/${investigation.id}`)).json()) as { messages: unknown[] };
		expect(full.messages).toHaveLength(2);
	});

	it('/ask routes investigation questions and supports follow-ups by id', async () => {
		const t = setup();
		const res = await t.call('/ask', { method: 'POST', json: { message: 'Why did b.com go down?' } });
		const body = (await res.json()) as { intent: string; investigationId: string };
		expect(body.intent).toBe('investigate');

		const follow = await t.call('/ask', { method: 'POST', json: { message: 'And what next?', investigationId: body.investigationId } });
		expect(await follow.json()).toMatchObject({ intent: 'follow_up' });
	});

	it('/ask runs a live check and records it', async () => {
		const t = setup();
		const res = await t.call('/ask', { method: 'POST', json: { message: 'Is cloudflare.com online?' } });
		expect(await res.json()).toMatchObject({ intent: 'check_endpoint', tool: 'check_endpoint' });
		expect(t.store.state().recentChecks[0].url).toBe('https://cloudflare.com/');
	});
});

describe('on-demand checks and alerts', () => {
	const DOWN = { online: false, statusCode: 503, responseTime: 10 };
	const UP = { online: true, statusCode: 200, responseTime: 10 };

	// "https://a.com" is normalised to "https://a.com/" by the API; "https://a.com/status" is unchanged.
	describe.each(['https://a.com', 'https://a.com/status'])('monitored as %s', (site) => {
		it.each([
			['/ask', { message: `Is ${site} online?` }],
			['/api/check', { url: site }],
		])('%s while a site is down leaves exactly one incident, one outage and one recovery alert', async (path, json) => {
			const t = setup({ env: { MONITORED_URLS: site } });
			const alerts: string[] = [];
			const cron = (result: typeof UP) =>
				runMonitoringCycle([site], { store: t.store, check: async () => result, notify: async (m) => void alerts.push(m), log: createTestLogger().log, retryDelayMs: 0 });

			t.check.mockResolvedValue(DOWN);
			expect((await t.call(path, { method: 'POST', json })).status).toBe(200);
			await cron(DOWN);
			expect({ active: t.store.state().activeIncidents, alerts: alerts.length }).toEqual({ active: [site], alerts: 1 });
			await cron(UP);
			expect({ active: t.store.state().activeIncidents, alerts: alerts.length }).toEqual({ active: [], alerts: 2 });
		});
	});

	it('does not hide a recovery alert when the site is checked after it comes back', async () => {
		const t = setup();
		await t.store.processCheck(makeCheck('https://a.com', false, 5));
		await t.call('/api/check', { method: 'POST', json: { url: 'a.com' } });
		expect(t.store.state().activeIncidents).toEqual(['https://a.com']); // left for the monitoring cycle to resolve and announce
	});

	it('never opens an incident for a site that is not monitored', async () => {
		const t = setup();
		t.check.mockResolvedValue(DOWN);
		await t.call('/ask', { method: 'POST', json: { message: 'Is elsewhere.com online?' } });
		expect(t.store.state().activeIncidents).toEqual([]);
		expect(t.store.state().recentChecks).toHaveLength(1);
	});
});

describe('chat memory', () => {
	const ask = (t: ReturnType<typeof setup>, message: string) => t.call('/ask', { method: 'POST', json: { message } });
	const history = async (t: ReturnType<typeof setup>) =>
		((await (await t.call('/api/chat', { headers: { authorization: `Bearer ${TOKEN}` } })).json()) as { messages: { role: string; content: string }[] }).messages;

	it('stores each question and answer, and returns them in order', async () => {
		const t = setup();
		await ask(t, 'Hello there');
		await ask(t, 'Show me the incident history');
		expect((await history(t)).map((m) => [m.role, m.content])).toEqual([
			['user', 'Hello there'],
			['assistant', 'AI says: all good.'],
			['user', 'Show me the incident history'],
			['assistant', 'AI says: all good.'],
		]);
	});

	it.each(['Thanks, tell me more', 'Show me the incident history', 'Why did b.com go down?'])('gives the model earlier turns: %s', async (message) => {
		const t = setup();
		await ask(t, 'My name is Sam');
		await ask(t, message);
		const { messages } = t.aiRun.mock.calls[1][1] as { messages: { role: string; content: string }[] };
		expect(messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
		expect(messages[1].content).toBe('My name is Sam');
	});

	it('resolves "it" to the last website mentioned', async () => {
		const t = setup();
		await ask(t, 'Is cloudflare.com online?');
		await ask(t, 'Check it again');
		expect(t.check.mock.calls).toEqual([['https://cloudflare.com/'], ['https://cloudflare.com/']]);
	});

	it('keeps only the most recent turns and caps their length', async () => {
		const t = setup({ ai: async () => ({ response: 'y'.repeat(LIMITS.chatTurnChars + 500) }) });
		for (let i = 0; i < LIMITS.chatTurns; i++) await ask(t, `Hello ${i}`);
		const messages = await history(t);
		expect(messages).toHaveLength(LIMITS.chatTurns);
		expect(messages.at(-2)?.content).toBe(`Hello ${LIMITS.chatTurns - 1}`);
		expect(messages.at(-1)?.content).toHaveLength(LIMITS.chatTurnChars);
	});

	it('can be cleared', async () => {
		const t = setup();
		await ask(t, 'Hello there');
		expect((await t.call('/api/chat', { method: 'DELETE' })).status).toBe(200);
		expect(await history(t)).toEqual([]);
	});

	it('is private: needs the token and never appears in the public dashboard', async () => {
		const t = setup();
		await ask(t, 'Hello private-question');
		expect((await t.call('/api/chat')).status).toBe(401);
		expect((await t.call('/api/chat', { method: 'DELETE', auth: false })).status).toBe(401);
		expect(await (await t.call('/api/dashboard')).text()).not.toContain('private-question');
	});
});

describe('public visitor chat', () => {
	const ALICE = '3f0c1c1e-6f0a-4c5e-9a54-0a3f1f0c9b11';
	const BOB = '9b2d7a44-1c1f-4f0e-8c22-5d7e6a1b2c33';
	type T = ReturnType<typeof setup>;
	const visit = (t: T, path: string, session: string, init: { method?: string; json?: unknown } = {}, ip = '203.0.113.1') =>
		t.call(path, { ...init, auth: false, headers: { 'x-chat-session': session, 'cf-connecting-ip': ip } });
	const ask = (t: T, message: string, session = ALICE, ip?: string) => visit(t, '/ask', session, { method: 'POST', json: { message } }, ip);
	const history = async (t: T, session: string) => ((await (await visit(t, '/api/chat', session)).json()) as { messages: { content: string }[] }).messages;

	it('works without a token and keeps each browser history private', async () => {
		const t = setup();
		expect((await ask(t, 'Hello from Alice')).status).toBe(200);
		expect((await history(t, ALICE)).map((m) => m.content)).toEqual(['Hello from Alice', 'AI says: all good.']);
		expect(await history(t, BOB)).toEqual([]);
		expect(t.store.state().chat).toEqual([]); // the admin conversation is separate
		await visit(t, '/api/chat', ALICE, { method: 'DELETE' });
		expect(await history(t, ALICE)).toEqual([]);
	});

	it('never changes monitoring state, even when a site is down', async () => {
		const t = setup();
		const before = structuredClone(t.store.state());
		t.check.mockResolvedValue({ online: false, statusCode: 503, responseTime: 10 });
		expect(await (await ask(t, 'Is a.com online?')).json()).toMatchObject({ tool: 'check_endpoint', result: { online: false } });
		expect(await (await ask(t, 'Why did b.com go down?')).json()).toMatchObject({ tool: 'investigate', answer: 'AI says: all good.' });
		expect(t.store.state()).toEqual(before);
	});

	it.each(['Is evil.com online?', 'Why is evil.com down?'])('only covers monitored sites: %s', async (message) => {
		const t = setup();
		const body = (await (await ask(t, message)).json()) as { answer: string };
		expect(body.answer).toContain('a.com, b.com');
		expect(t.check).not.toHaveBeenCalled();
		expect(t.aiRun).not.toHaveBeenCalled();
	});

	it('limits messages per minute and per day for each IP, even across sessions', async () => {
		const t = setup();
		for (let i = 0; i < VISITOR_LIMITS.perVisitorPerMinute; i++) expect((await ask(t, 'Hello')).status).toBe(200);
		expect((await ask(t, 'Hello', BOB)).status).toBe(429);
		expect((await ask(t, 'Hello', BOB, '203.0.113.2')).status).toBe(200);
		for (let i = VISITOR_LIMITS.perVisitorPerMinute; i < VISITOR_LIMITS.perVisitorPerDay; i++) {
			t.clock.now += 60_000;
			expect((await ask(t, 'Hello')).status).toBe(200);
		}
		t.clock.now += 60_000;
		expect((await ask(t, 'Hello')).status).toBe(429);
		t.clock.now += 24 * 60 * 60_000;
		expect((await ask(t, 'Hello')).status).toBe(200);
	});

	it('caps the total per day across all visitors without calling the model', async () => {
		const t = setup();
		for (let i = 0; i < VISITOR_LIMITS.perDay; i++) await ask(t, 'Hello', ALICE, `198.51.100.${i}`);
		expect(t.aiRun).toHaveBeenCalledTimes(VISITOR_LIMITS.perDay);
		expect((await ask(t, 'Hello', BOB, '192.0.2.1')).status).toBe(429);
		expect(t.aiRun).toHaveBeenCalledTimes(VISITOR_LIMITS.perDay);
	});

	it('expires old conversations and never stores the raw IP', async () => {
		const t = setup();
		await ask(t, 'Hello');
		expect(JSON.stringify(t.visitors.state())).not.toContain('203.0.113.1');
		t.clock.now += VISITOR_LIMITS.retentionMs;
		expect(await history(t, ALICE)).toEqual([]);
		await ask(t, 'Hello', BOB);
		expect(Object.keys(t.visitors.state().sessions)).toEqual([BOB]);
	});

	it('does not unlock anything else', async () => {
		const t = setup();
		for (const path of ['/api/check', '/api/investigate', '/api/incidents/resolve', '/api/monitoring/run', '/api/admin/test-discord']) {
			expect((await visit(t, path, ALICE, { method: 'POST', json: {} })).status).toBe(401);
		}
		expect((await visit(t, '/ask', ALICE, { method: 'POST', json: { message: 'next?', investigationId: 'inv-abcdef123' } })).status).toBe(401);
		expect((await visit(t, '/api/chat', 'not-a-uuid')).status).toBe(400);
		// A wrong token is rejected, not downgraded to a visitor
		expect((await t.call('/api/chat', { headers: { authorization: 'Bearer nope', 'x-chat-session': ALICE } })).status).toBe(401);
	});

	it('groups IPv6 addresses by /64', () => {
		expect(ipGroup('2001:db8:1:2:aaaa::1')).toBe(ipGroup('2001:0db8:0001:0002:ffff:1:2:3'));
		expect(ipGroup('2001:db8::1')).toBe('2001:db8:0:0');
		expect(ipGroup('203.0.113.1')).toBe('203.0.113.1');
	});
});

describe('intent detection', () => {
	it.each([
		['Why did example.com go down?', 'investigate'],
		['Investigate unusual response times', 'investigate'],
		['Show me the incident history', 'incident_history'],
		['What is the total downtime?', 'incident_history'],
		['Show recent network checks', 'recent_checks'],
		['Which website has the worst uptime?', 'recent_checks'],
		['Is example.com online?', 'check_endpoint'],
		['Hello there', 'unknown'],
	])('%s -> %s', (message, intent) => {
		expect(detectIntent(message)).toBe(intent);
	});

	it('extracts and normalises URLs', () => {
		expect(extractUrl('check example.com, please')).toBe('https://example.com/');
		expect(extractUrl('check http://localhost:8080')).toBeNull();
		expect(extractUrl('nothing here')).toBeNull();
	});
});
