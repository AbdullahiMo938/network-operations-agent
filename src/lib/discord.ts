import type { CheckResult, Incident } from '../types';
import { calculateOutageDuration, formatDuration } from './analytics';

const WEBHOOK_HOSTS = new Set(['discord.com', 'discordapp.com', 'canary.discord.com', 'ptb.discord.com']);

/**
 * Only accept real Discord webhook URLs, so a mis-set secret can never make the
 * Worker POST monitoring data to an arbitrary host.
 */
export function isValidDiscordWebhookUrl(value: string | undefined | null): value is string {
	if (!value) return false;
	try {
		const url = new URL(value);
		return url.protocol === 'https:' && WEBHOOK_HOSTS.has(url.hostname) && /^\/api\/webhooks\/\d+\/[\w-]+\/?$/.test(url.pathname);
	} catch {
		return false;
	}
}

export class DiscordNotConfiguredError extends Error {
	constructor() {
		super('Discord webhook is not configured or is not a valid Discord webhook URL');
		this.name = 'DiscordNotConfiguredError';
	}
}

export async function sendDiscordAlert(
	webhookUrl: string | undefined,
	message: string,
	fetchImpl: typeof fetch = fetch,
): Promise<void> {
	if (!isValidDiscordWebhookUrl(webhookUrl)) throw new DiscordNotConfiguredError();

	const response = await fetchImpl(webhookUrl, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		// allowed_mentions: no @everyone/@here/role pings, whatever the message contains.
		body: JSON.stringify({ content: message.slice(0, 2000), allowed_mentions: { parse: [] } }),
		signal: AbortSignal.timeout(5000),
	});

	if (!response.ok) {
		// Deliberately do not include the response body or URL: they may echo the webhook token.
		throw new Error(`Discord webhook failed with HTTP ${response.status}`);
	}
}

export function outageMessage(check: CheckResult, at: string): string {
	const status = check.statusCode ? `HTTP ${check.statusCode}` : (check.failureReason ?? 'no response');
	return `🔴 WEBSITE DOWN\n${check.url}\nStatus: Offline (${status})\nTime: ${at}`;
}

export function recoveryMessage(check: CheckResult, incident: Incident | null, at: string): string {
	const duration = incident ? `\nOutage duration: ${formatDuration(calculateOutageDuration(incident))}` : '';
	return `🟢 WEBSITE RECOVERED\n${check.url}\nStatus: Online\nResponse time: ${check.responseTime}ms${duration}\nTime: ${at}`;
}
