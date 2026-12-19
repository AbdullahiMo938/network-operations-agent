import type { ChatTurn, Investigation, InvestigationFindings } from '../types';
import type { Logger } from './logger';

export const AI_MODEL = '@cf/zai-org/glm-4.7-flash';

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

/** The slice of the Workers AI binding we use; lets tests pass a fake. */
export type AiRunner = { run(model: string, input: { messages: ChatMessage[]; max_tokens?: number }): Promise<unknown> };

/** Pull the text out of either the OpenAI-style or the classic Workers AI response shape. */
export function extractAiText(response: unknown): string | null {
	if (!response || typeof response !== 'object') return null;
	const r = response as { choices?: { message?: { content?: unknown } }[]; response?: unknown };
	const text = r.choices?.[0]?.message?.content ?? r.response;
	return typeof text === 'string' && text.trim() ? text.trim() : null;
}

// GLM-4.7-flash reasons before answering; a small max_tokens is consumed by reasoning and leaves no content.
/** Run a chat completion; returns null (never throws) so callers can fall back to deterministic text. */
export async function chat(ai: AiRunner | undefined, messages: ChatMessage[], log: Logger, maxTokens = 4096): Promise<string | null> {
	if (!ai) return null;
	const started = Date.now();
	try {
		const response = await ai.run(AI_MODEL, { messages, max_tokens: maxTokens });
		const text = extractAiText(response);
		const finishReason = (response as { choices?: { finish_reason?: string }[] })?.choices?.[0]?.finish_reason;
		log.info('ai.completed', { model: AI_MODEL, durationMs: Date.now() - started, empty: text === null, finishReason: finishReason ?? null });
		if (text === null) log.warn('ai.empty_response', { shape: describeShape(response) });
		return text;
	} catch (error) {
		log.error('ai.failed', { model: AI_MODEL, durationMs: Date.now() - started, error });
		return null;
	}
}

/** Keys and value types only (no content), for diagnosing unexpected model responses. */
function describeShape(value: unknown, depth = 0): unknown {
	if (depth > 3 || value === null || typeof value !== 'object') return value === null ? null : typeof value;
	if (Array.isArray(value)) return value.length ? [describeShape(value[0], depth + 1)] : [];
	return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, describeShape(v, depth + 1)]));
}

const INVESTIGATOR_PROMPT = `You are a senior network operations engineer investigating website availability problems.
You are given FINDINGS produced by automated analysis of real monitoring data.
Rules:
- Use only the findings. Never invent metrics, timestamps, status codes or causes.
- Never calculate durations yourself: quote the durations already written in incidentSummaries. "analysedAt" is the current time.
- If the data is insufficient, say so and say what data would help.
- Be concise and practical. Use short sections: "Summary", "Likely causes", "Recommended next steps".
- Rank causes by confidence and cite the evidence for each.`;

const CHAT_CONTEXT_TURNS = 10;

/** The most recent chat turns, in the shape the model expects. */
export function chatContext(history: ChatTurn[]): ChatMessage[] {
	return history.slice(-CHAT_CONTEXT_TURNS).map(({ role, content }) => ({ role, content }));
}

export function investigationMessages(question: string, findings: InvestigationFindings, history: ChatTurn[] = []): ChatMessage[] {
	return [
		{ role: 'system', content: INVESTIGATOR_PROMPT },
		...chatContext(history),
		{ role: 'user', content: `Question: ${question}\n\nFINDINGS (JSON):\n${JSON.stringify(findings)}` },
	];
}

/** Build the conversation for a follow-up question about a stored investigation. */
export function followUpMessages(investigation: Investigation, question: string): ChatMessage[] {
	return [
		{ role: 'system', content: INVESTIGATOR_PROMPT + '\nThis is a follow-up question about an earlier investigation.' },
		{
			role: 'user',
			content: `Original question: ${investigation.question}\n\nFINDINGS (JSON, captured ${investigation.createdAt}):\n${JSON.stringify(investigation.findings)}`,
		},
		{ role: 'assistant', content: investigation.summary },
		...investigation.messages.map((m) => ({ role: m.role, content: m.content })),
		{ role: 'user', content: question },
	];
}
