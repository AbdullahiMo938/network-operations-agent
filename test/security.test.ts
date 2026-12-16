import { describe, expect, it, vi } from 'vitest';
import { requireAdmin, timingSafeEqualStrings } from '../src/lib/auth';
import { DiscordNotConfiguredError, isValidDiscordWebhookUrl, sendDiscordAlert } from '../src/lib/discord';
import { createLogger, redact } from '../src/lib/logger';
import { HttpError, normaliseTargetUrl } from '../src/lib/validation';

const WEBHOOK = 'https://discord.com/api/webhooks/123456789/abc-DEF_123';
const TOKEN = 'a'.repeat(32);

describe('Discord webhook configuration', () => {
	it.each([
		[WEBHOOK, true],
		['https://discordapp.com/api/webhooks/1/x', true],
		['http://discord.com/api/webhooks/1/x', false],
		['https://evil.com/api/webhooks/1/x', false],
		['https://discord.com.evil.com/api/webhooks/1/x', false],
		['https://discord.com/api/users/1', false],
		['', false],
		[undefined, false],
		['not a url', false],
	])('isValidDiscordWebhookUrl(%s) = %s', (url, expected) => {
		expect(isValidDiscordWebhookUrl(url)).toBe(expected);
	});

	it('refuses to send when the webhook is missing or invalid', async () => {
		const fetchImpl = vi.fn();
		await expect(sendDiscordAlert(undefined, 'x', fetchImpl)).rejects.toBeInstanceOf(DiscordNotConfiguredError);
		await expect(sendDiscordAlert('https://evil.com/hook', 'x', fetchImpl)).rejects.toBeInstanceOf(DiscordNotConfiguredError);
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it('disables mentions and caps message length', async () => {
		const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 204 }));
		await sendDiscordAlert(WEBHOOK, '@everyone ' + 'x'.repeat(3000), fetchImpl as unknown as typeof fetch);
		const body = JSON.parse(fetchImpl.mock.calls[0][1].body as string);
		expect(body.allowed_mentions).toEqual({ parse: [] });
		expect(body.content).toHaveLength(2000);
	});

	it('does not leak the webhook URL in errors', async () => {
		const fetchImpl = async () => new Response('bad', { status: 401 });
		const error = await sendDiscordAlert(WEBHOOK, 'x', fetchImpl).catch((e: Error) => e);
		expect(String(error)).toContain('HTTP 401');
		expect(String(error)).not.toContain('abc-DEF_123');
	});
});

describe('admin authentication', () => {
	const req = (auth?: string) => new Request('https://x/api/check', { headers: auth ? { authorization: auth } : {} });

	it('accepts the correct bearer token', async () => {
		await expect(requireAdmin(req(`Bearer ${TOKEN}`), TOKEN)).resolves.toBeUndefined();
	});

	it.each([undefined, 'Bearer wrong-token-wrong-token', `Basic ${TOKEN}`, TOKEN])('rejects %s with 401', async (header) => {
		await expect(requireAdmin(req(header), TOKEN)).rejects.toMatchObject({ status: 401 });
	});

	it('fails closed (503) when no token is configured or it is too short', async () => {
		await expect(requireAdmin(req('Bearer x'), undefined)).rejects.toMatchObject({ status: 503 });
		await expect(requireAdmin(req('Bearer short'), 'short')).rejects.toMatchObject({ status: 503 });
	});

	it('timingSafeEqualStrings compares correctly', async () => {
		expect(await timingSafeEqualStrings('abc', 'abc')).toBe(true);
		expect(await timingSafeEqualStrings('abc', 'abd')).toBe(false);
		expect(await timingSafeEqualStrings('abc', 'abcd')).toBe(false);
	});
});

describe('URL validation', () => {
	it('normalises bare domains and strips trailing punctuation', () => {
		expect(normaliseTargetUrl('example.com.')).toBe('https://example.com/');
		expect(normaliseTargetUrl('http://example.com/path')).toBe('http://example.com/path');
	});

	it.each(['ftp://example.com', 'https://user:pass@example.com', 'http://localhost', 'http://127.0.0.1', 'http://10.0.0.5', 'http://192.168.1.1', 'http://169.254.169.254', 'https://intranet'])(
		'rejects %s',
		(url) => {
			expect(() => normaliseTargetUrl(url)).toThrow();
		},
	);

	it('HttpError carries status and details', () => {
		const e = new HttpError(400, 'bad', [{ path: 'x' }]);
		expect(e.status).toBe(400);
		expect(e.details).toEqual([{ path: 'x' }]);
	});
});

describe('structured logging', () => {
	it('emits one JSON object per line with level, event and context', () => {
		const lines: string[] = [];
		const log = createLogger({ service: 'test' }, (l) => lines.push(l)).child({ requestId: 'r1' });
		log.info('thing.happened', { count: 2 });
		const entry = JSON.parse(lines[0]);
		expect(entry).toMatchObject({ level: 'info', event: 'thing.happened', service: 'test', requestId: 'r1', count: 2 });
		expect(entry.time).toMatch(/^\d{4}-/);
	});

	it('redacts secrets and serialises errors', () => {
		expect(
			redact({ DISCORD_WEBHOOK_URL: 'https://secret', headers: { Authorization: 'Bearer x' }, apiKey: 'k', error: new Error('nope'), ok: 1 }),
		).toEqual({ DISCORD_WEBHOOK_URL: '[redacted]', headers: { Authorization: '[redacted]' }, apiKey: '[redacted]', error: { name: 'Error', message: 'nope' }, ok: 1 });
	});
});
