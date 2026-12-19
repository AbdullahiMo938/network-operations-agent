// HTTP API for the Worker. Has no dependency on `cloudflare:workers` or the Agents SDK,
// so the whole API (auth, validation, error handling) is covered by plain Vitest unit tests.

import type { AgentState, ChatTurn, CheckResult, CheckTransition, Incident, Investigation, NotificationRecord } from './types';
import { chat, chatContext, followUpMessages, investigationMessages, type AiRunner } from './lib/ai';
import { requireAdmin } from './lib/auth';
import { buildDashboard } from './lib/dashboard';
import { sendDiscordAlert, DiscordNotConfiguredError } from './lib/discord';
import { fallbackSummary, investigate } from './lib/investigation';
import { createLogger, type Logger } from './lib/logger';
import { checkEndpoint, parseMonitoredUrls, runMonitoringCycle, type EndpointResult } from './lib/monitoring';
import {
	calculateActiveDowntime,
	calculateAverageDowntime,
	calculateAverageResponseTime,
	calculateDowntimePerWebsite,
	calculateTotalDowntime,
	calculateUptimePercentage,
	analyseIncidents,
	countActiveIncidents,
	formatDuration,
	getLongestActiveIncident,
	getMostUnreliableWebsites,
	getSlowestWebsites,
} from './lib/analytics';
import {
	AskSchema,
	CheckSchema,
	FollowUpSchema,
	HttpError,
	InvestigateSchema,
	InvestigationIdSchema,
	ResolveIncidentSchema,
	VisitorSessionSchema,
	normaliseTargetUrl,
	parseJsonBody,
} from './lib/validation';
import { VISITOR_LIMITS, visitorKey, type QuotaDecision } from './lib/visitors';

export type AppEnv = {
	AI?: unknown;
	DISCORD_WEBHOOK_URL?: string;
	ADMIN_API_TOKEN?: string;
	MONITORED_URLS?: string;
};

/** The Durable Object's RPC surface used by the API. */
export type AgentStore = {
	getState(): Promise<AgentState>;
	/** Record a check and open or resolve incidents. Only for the monitoring cycle, which also sends the alerts. */
	processCheck(check: CheckResult): Promise<CheckTransition>;
	/** Record a check without touching incidents. */
	recordCheck(check: CheckResult): Promise<void>;
	resolveIncident(url: string): Promise<Incident | null>;
	recordNotification(notification: NotificationRecord): Promise<void>;
	saveInvestigation(investigation: Investigation): Promise<void>;
	getInvestigation(id: string): Promise<Investigation | null>;
	getChat(): Promise<ChatTurn[]>;
	appendChat(turns: ChatTurn[]): Promise<void>;
	clearChat(): Promise<void>;
};

/** Storage for the public chat, kept apart from the monitoring state. */
export type VisitorStore = {
	takeVisitorQuota(visitor: string): Promise<QuotaDecision>;
	getVisitorChat(session: string): Promise<ChatTurn[]>;
	appendVisitorChat(session: string, turns: ChatTurn[]): Promise<void>;
	clearVisitorChat(session: string): Promise<void>;
};

/** Identifies a visitor's private chat. Random and unguessable, so it also acts as the key to it. */
export const CHAT_SESSION_HEADER = 'x-chat-session';

export type RouterDeps = {
	getStore(env: AppEnv): AgentStore;
	getVisitorStore(env: AppEnv): VisitorStore;
	routeAgent?: (request: Request, env: AppEnv) => Promise<Response | null>;
	check?: (url: string) => Promise<EndpointResult>;
	fetchImpl?: typeof fetch;
	log?: Logger;
	now?: () => number;
};

const SECURITY_HEADERS = {
	'Cache-Control': 'no-store',
	'X-Content-Type-Options': 'nosniff',
	'Referrer-Policy': 'no-referrer',
};

function json(data: unknown, status = 200, requestId?: string): Response {
	return Response.json(data, { status, headers: { ...SECURITY_HEADERS, ...(requestId ? { 'X-Request-Id': requestId } : {}) } });
}

export type Intent = 'investigate' | 'incident_history' | 'recent_checks' | 'check_endpoint' | 'unknown';

export function detectIntent(message: string): Intent {
	const m = message.toLowerCase();
	// Investigation first: "why did example.com go down?" is an investigation, not a history lookup.
	if (/\b(investigate|investigation|why|cause[sd]?|diagnos\w*|troubleshoot\w*|root cause|anomal\w*|unusual|pattern|spikes?|flapping)\b/.test(m)) {
		return 'investigate';
	}
	if (/\b(incidents?|outages?|downtime|recovery|recovered|resolved)\b/.test(m)) return 'incident_history';
	if (/\b(previous|past|history|historical|recent|earlier|stored|compare|trend|last|uptime|slowest|response times?)\b/.test(m)) return 'recent_checks';
	if (/\b(check|online|offline|up|down|ping|reachable|test)\b/.test(m)) return 'check_endpoint';
	return 'unknown';
}

export function extractUrl(message: string): string | null {
	const match = message.match(/https?:\/\/[^\s]+|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s]*)?/i);
	if (!match) return null;
	try {
		return normaliseTargetUrl(match[0]);
	} catch {
		return null;
	}
}

/** The URL in the message or, for "check it again" style messages, the last one the user mentioned. */
export function resolveTarget(message: string, history: ChatTurn[]): string | null {
	const direct = extractUrl(message);
	if (direct || !/\b(it|its|again|that (?:site|website|one)|this (?:site|website|one))\b/i.test(message)) return direct;
	for (const turn of [...history].reverse()) {
		const earlier = turn.role === 'user' ? extractUrl(turn.content) : null;
		if (earlier) return earlier;
	}
	return null;
}

function safeNormalise(url: string): string {
	try {
		return new URL(url).toString();
	} catch {
		return url;
	}
}

function newInvestigationId(): string {
	return `inv-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
}

export async function handleRequest(request: Request, env: AppEnv, deps: RouterDeps): Promise<Response> {
	const requestId = crypto.randomUUID();
	const url = new URL(request.url);
	const log = (deps.log ?? createLogger()).child({ requestId, method: request.method, path: url.pathname });
	const now = deps.now ?? Date.now;
	const started = now();
	const check = deps.check ?? ((u: string) => checkEndpoint(u, { fetchImpl: deps.fetchImpl }));
	const ai = env.AI as AiRunner | undefined;
	const monitored = () => parseMonitoredUrls(env.MONITORED_URLS, log);

	/**
	 * On-demand check. It never opens or resolves incidents: the monitoring cycle does that, with its
	 * retry and Discord alert. Monitored sites are recorded under their configured URL.
	 */
	const runCheck = async (target: string): Promise<CheckResult> => ({
		url: monitored().find((u) => safeNormalise(u) === target) ?? target,
		checkedAt: new Date(now()).toISOString(),
		...(await check(target)),
	});

	const createInvestigation = async (store: AgentStore, question: string, target: string | null, history: ChatTurn[] = []): Promise<Investigation> => {
		const state = await store.getState();
		const findings = investigate(state, monitored(), target, now());
		const aiSummary = await chat(ai, investigationMessages(question, findings, history), log);
		const investigation: Investigation = {
			id: newInvestigationId(),
			createdAt: new Date(now()).toISOString(),
			target,
			question,
			findings,
			summary: aiSummary ?? fallbackSummary(findings),
			aiGenerated: aiSummary !== null,
			messages: [],
		};
		await store.saveInvestigation(investigation);
		log.info('investigation.created', { investigationId: investigation.id, target, aiGenerated: investigation.aiGenerated });
		return investigation;
	};

	const answerFollowUp = async (store: AgentStore, id: string, question: string) => {
		const investigation = await store.getInvestigation(id);
		if (!investigation) throw new HttpError(404, 'Investigation not found');
		const aiAnswer = await chat(ai, followUpMessages(investigation, question), log);
		const answer = aiAnswer ?? `AI is currently unavailable. Recorded findings for this investigation:\n${fallbackSummary(investigation.findings)}`;
		const at = new Date(now()).toISOString();
		const updated: Investigation = {
			...investigation,
			messages: [...investigation.messages, { role: 'user', content: question, at }, { role: 'assistant', content: answer, at }],
		};
		await store.saveInvestigation(updated);
		return { investigation: updated, answer, aiGenerated: aiAnswer !== null };
	};

	const route = async (): Promise<Response> => {
		const { pathname } = url;
		const method = request.method;
		const isApi = pathname.startsWith('/api/') || pathname === '/ask' || pathname.startsWith('/agents/');
		if (!isApi) return new Response('Not found', { status: 404, headers: SECURITY_HEADERS });

		// ---------- public, read-only ----------
		if (pathname === '/api/health') {
			if (method !== 'GET') throw new HttpError(405, 'Method not allowed');
			return json({ ok: true, time: new Date(now()).toISOString() }, 200, requestId);
		}
		if (pathname === '/api/dashboard') {
			if (method !== 'GET') throw new HttpError(405, 'Method not allowed');
			const state = await deps.getStore(env).getState();
			return json(buildDashboard(state, monitored(), now()), 200, requestId);
		}
		if (pathname === '/api/incidents') {
			if (method !== 'GET') throw new HttpError(405, 'Method not allowed');
			const state = await deps.getStore(env).getState();
			return json({ activeIncidents: state.activeIncidents, incidents: analyseIncidents(state.incidentHistory, now()) }, 200, requestId);
		}
		if (pathname === '/api/investigations') {
			if (method !== 'GET') throw new HttpError(405, 'Method not allowed');
			const state = await deps.getStore(env).getState();
			const list = (state.investigations ?? []).map(({ id, createdAt, target, question, summary, aiGenerated, messages }) => ({
				id,
				createdAt,
				target,
				question,
				summary,
				aiGenerated,
				followUps: messages.filter((m) => m.role === 'user').length,
			}));
			return json({ investigations: list }, 200, requestId);
		}

		const investigationMatch = /^\/api\/investigations\/([^/]+)(\/messages)?$/.exec(pathname);
		if (investigationMatch && method === 'GET' && !investigationMatch[2]) {
			const id = InvestigationIdSchema.safeParse(investigationMatch[1]);
			if (!id.success) throw new HttpError(400, 'Invalid investigation id');
			const investigation = await deps.getStore(env).getInvestigation(id.data);
			if (!investigation) throw new HttpError(404, 'Investigation not found');
			return json(investigation, 200, requestId);
		}

		// ---------- public chat: read-only and rate limited ----------
		const chatSession = request.headers.get(CHAT_SESSION_HEADER);
		if (chatSession !== null && !request.headers.has('authorization') && (pathname === '/ask' || pathname === '/api/chat')) {
			const session = VisitorSessionSchema.safeParse(chatSession);
			if (!session.success) throw new HttpError(400, 'Invalid chat session');
			return handleVisitorChat(session.data);
		}

		// ---------- everything below is protected ----------
		await requireAdmin(request, env.ADMIN_API_TOKEN);
		const store = deps.getStore(env);

		if (investigationMatch && investigationMatch[2]) {
			if (method !== 'POST') throw new HttpError(405, 'Method not allowed');
			const id = InvestigationIdSchema.safeParse(investigationMatch[1]);
			if (!id.success) throw new HttpError(400, 'Invalid investigation id');
			const body = await parseJsonBody(request, FollowUpSchema);
			const result = await answerFollowUp(store, id.data, body.question);
			return json({ success: true, investigationId: id.data, answer: result.answer, aiGenerated: result.aiGenerated, messages: result.investigation.messages }, 200, requestId);
		}

		if (pathname === '/api/chat') {
			if (method === 'GET') return json({ messages: await store.getChat() }, 200, requestId);
			if (method !== 'DELETE') throw new HttpError(405, 'Method not allowed');
			await store.clearChat();
			return json({ success: true }, 200, requestId);
		}

		if (pathname === '/api/investigate') {
			if (method !== 'POST') throw new HttpError(405, 'Method not allowed');
			const body = await parseJsonBody(request, InvestigateSchema);
			const question = body.question ?? (body.url ? `Investigate the health of ${body.url}` : 'Investigate the health of all monitored websites');
			const investigation = await createInvestigation(store, question, body.url ?? null);
			return json({ success: true, investigation }, 201, requestId);
		}

		if (pathname === '/api/check') {
			if (method !== 'POST') throw new HttpError(405, 'Method not allowed');
			const body = await parseJsonBody(request, CheckSchema);
			const result = await runCheck(body.url);
			await store.recordCheck(result);
			return json({ success: true, result }, 200, requestId);
		}

		if (pathname === '/api/incidents/resolve') {
			if (method !== 'POST') throw new HttpError(405, 'Method not allowed');
			const { url: requested } = await parseJsonBody(request, ResolveIncidentSchema);
			// Match the stored URL exactly, or after normalisation ("https://x.com" vs "https://x.com/").
			const same = (a: string, b: string) => a === b || safeNormalise(a) === safeNormalise(b);
			const active = (await store.getState()).activeIncidents.find((u) => same(u, requested));
			if (!active) throw new HttpError(404, 'No active incident for that URL');
			const incident = await store.resolveIncident(active);
			log.info('incident.manually_resolved', { url: active });
			return json({ success: true, incident }, 200, requestId);
		}

		if (pathname === '/api/monitoring/run') {
			if (method !== 'POST') throw new HttpError(405, 'Method not allowed');
			const summary = await runMonitoringCycle(monitored(), {
				store,
				check,
				notify: (message) => sendDiscordAlert(env.DISCORD_WEBHOOK_URL, message, deps.fetchImpl),
				log,
			});
			return json({ success: true, summary }, 200, requestId);
		}

		if (pathname === '/api/admin/test-discord') {
			if (method !== 'POST') throw new HttpError(405, 'Method not allowed');
			try {
				await sendDiscordAlert(env.DISCORD_WEBHOOK_URL, '🟢 Network Operations Agent: Discord notifications are working!', deps.fetchImpl);
			} catch (error) {
				if (error instanceof DiscordNotConfiguredError) throw new HttpError(503, error.message);
				log.error('discord.test_failed', { error });
				throw new HttpError(502, 'Discord rejected the test notification');
			}
			return json({ success: true, message: 'Discord test notification sent' }, 200, requestId);
		}

		if (pathname === '/ask') {
			if (method !== 'POST') throw new HttpError(405, 'Method not allowed');
			const { message, investigationId } = await parseJsonBody(request, AskSchema);
			// Follow-ups by id are remembered with their investigation instead of the chat.
			if (investigationId) {
				const result = await answerFollowUp(store, investigationId, message);
				return json({ success: true, intent: 'follow_up', investigationId, answer: result.answer }, 200, requestId);
			}
			const askedAt = new Date(now()).toISOString();
			const reply = await handleAsk(store, message, await store.getChat(), false);
			await store.appendChat([
				{ role: 'user', content: message, at: askedAt },
				{ role: 'assistant', content: reply.answer, at: new Date(now()).toISOString() },
			]);
			return json(reply, 200, requestId);
		}

		if (pathname.startsWith('/agents/') && deps.routeAgent) {
			const response = await deps.routeAgent(request, env);
			if (response) return response;
		}

		throw new HttpError(404, 'Not found');

		async function handleVisitorChat(session: string): Promise<Response> {
			const visitors = deps.getVisitorStore(env);
			if (pathname === '/api/chat') {
				if (method === 'GET') return json({ messages: await visitors.getVisitorChat(session) }, 200, requestId);
				if (method !== 'DELETE') throw new HttpError(405, 'Method not allowed');
				await visitors.clearVisitorChat(session);
				return json({ success: true }, 200, requestId);
			}

			if (method !== 'POST') throw new HttpError(405, 'Method not allowed');
			const { message, investigationId } = await parseJsonBody(request, AskSchema);
			if (investigationId) throw new HttpError(401, 'Investigation follow-ups need the admin token');
			const askedAt = now();
			const visitor = await visitorKey(request.headers.get('cf-connecting-ip') ?? 'unknown', env.ADMIN_API_TOKEN ?? '', askedAt);
			const quota = await visitors.takeVisitorQuota(visitor);
			if (!quota.allowed) throw new HttpError(429, quota.reason);

			const reply = await handleAsk(deps.getStore(env), message, await visitors.getVisitorChat(session), true);
			await visitors.appendVisitorChat(session, [
				{ role: 'user', content: message, at: new Date(askedAt).toISOString() },
				{ role: 'assistant', content: reply.answer, at: new Date(now()).toISOString() },
			]);
			return json(reply, 200, requestId);
		}

		/** Visitors get the same tools, but only for monitored sites and without changing any stored state. */
		async function handleAsk(store: AgentStore, message: string, history: ChatTurn[], visitor: boolean) {
			const maxTokens = visitor ? VISITOR_LIMITS.maxOutputTokens : undefined;
			const intent = detectIntent(message);
			let target = resolveTarget(message, history);
			if (visitor && target && (intent === 'investigate' || intent === 'check_endpoint')) {
				const requested = target;
				target = monitored().find((u) => safeNormalise(u) === requested) ?? null;
				if (!target) {
					return { success: true, intent, answer: `The demo chat only covers the monitored websites: ${monitored().map((u) => new URL(u).hostname).join(', ')}.` };
				}
			}

			if (intent === 'investigate' && visitor) {
				const findings = investigate(await store.getState(), monitored(), target, now());
				const summary = await chat(ai, investigationMessages(message, findings, history), log, maxTokens);
				return { success: true, intent, tool: 'investigate', result: findings, answer: summary ?? fallbackSummary(findings) };
			}
			if (intent === 'investigate') {
				const investigation = await createInvestigation(store, message, target, history);
				return { success: true, intent, tool: 'investigate', investigationId: investigation.id, result: investigation.findings, answer: investigation.summary };
			}

			let tool: string | null = null;
			let result: unknown;
			if (intent === 'incident_history') {
				tool = 'get_incident_history';
				const incidents = (await store.getState()).incidentHistory;
				const t = now();
				result = {
					incidents: analyseIncidents(visitor ? incidents.slice(-20) : incidents, t),
					mostUnreliableWebsites: getMostUnreliableWebsites(incidents),
					totalDowntime: formatDuration(calculateTotalDowntime(incidents, t)),
					averageDowntime: formatDuration(calculateAverageDowntime(incidents, t)),
					downtimePerWebsite: calculateDowntimePerWebsite(incidents, t),
					activeDowntime: formatDuration(calculateActiveDowntime(incidents, t)),
					activeIncidentCount: countActiveIncidents(incidents),
					longestActiveIncident: getLongestActiveIncident(incidents, t),
				};
			} else if (intent === 'recent_checks') {
				tool = 'get_recent_checks';
				const checks = (await store.getState()).recentChecks;
				result = {
					recentChecks: checks.slice(0, 20),
					uptimePercentage: calculateUptimePercentage(checks),
					averageResponseTime: calculateAverageResponseTime(checks),
					slowestWebsites: getSlowestWebsites(checks),
				};
			} else if (intent === 'check_endpoint' && target) {
				tool = 'check_endpoint';
				const checkResult = await runCheck(safeNormalise(target));
				if (!visitor) await store.recordCheck(checkResult);
				result = checkResult;
			}

			if (tool === null) {
				const answer = await chat(
					ai,
					[
						{ role: 'system', content: 'You are a network operations assistant. Answer network-related questions briefly and politely decline anything else. If the user wants a website checked, ask them for the URL. No check was run for this message, so never claim that one was.' },
						...chatContext(history),
						{ role: 'user', content: message },
					],
					log,
					maxTokens,
				);
				return { success: true, intent, answer: answer ?? 'The AI assistant is unavailable right now. Try asking about incidents, recent checks, or a specific URL.' };
			}

			const answer = await chat(
				ai,
				[
					{
						role: 'system',
						content: 'You are a network operations assistant. Explain the data you are given clearly and concisely. Use only the data provided. If the data is an empty list, say there are no records yet.',
					},
					...chatContext(history),
					{ role: 'user', content: `Question: ${message}\n\nData from ${tool}:\n${JSON.stringify(result)}` },
				],
				log,
				maxTokens,
			);
			return { success: true, intent, tool, result, answer: answer ?? 'AI explanation unavailable; see the raw result.' };
		}
	};

	try {
		const response = await route();
		log.info('http.request', { status: response.status, durationMs: now() - started });
		return response;
	} catch (error) {
		if (error instanceof HttpError) {
			log.warn('http.client_error', { status: error.status, error: error.message, durationMs: now() - started });
			return json({ success: false, error: error.message, ...(error.details ? { details: error.details } : {}), requestId }, error.status, requestId);
		}
		log.error('http.unhandled_error', { error, durationMs: now() - started });
		return json({ success: false, error: 'Internal server error', requestId }, 500, requestId);
	}
}
