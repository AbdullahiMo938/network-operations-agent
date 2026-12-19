import { DurableObject } from 'cloudflare:workers';
import { routeAgentRequest } from 'agents';
import { NetworkOperationsAgent } from './agent';
import { handleRequest, type AgentStore, type AppEnv, type VisitorStore } from './router';
import { sendDiscordAlert } from './lib/discord';
import { createLogger } from './lib/logger';
import { checkEndpoint, parseMonitoredUrls, runMonitoringCycle } from './lib/monitoring';

export { NetworkOperationsAgent };

/**
 * Original Durable Object from Milestone 1. No longer used, but it stays exported because
 * the "v1" migration created it; removing it requires a `deleted_classes` migration.
 */
export class MyDurableObject extends DurableObject<Env> {
	async sayHello(name: string): Promise<string> {
		return `Hello, ${name}!`;
	}
}

const AGENT_NAME = 'network-ops';
const PUBLIC_CHAT_NAME = 'public-chat';

function getStore(env: Env): AgentStore {
	return env.NETWORK_OPERATIONS_AGENT.getByName(AGENT_NAME) as unknown as AgentStore;
}

export default {
	async fetch(request, env): Promise<Response> {
		return handleRequest(request, env as unknown as AppEnv, {
			getStore: () => getStore(env),
			getVisitorStore: () => env.NETWORK_OPERATIONS_AGENT.getByName(PUBLIC_CHAT_NAME) as unknown as VisitorStore,
			routeAgent: (req) => routeAgentRequest(req, env),
		});
	},

	// Cloudflare Cron Trigger (see "triggers" in wrangler.jsonc).
	async scheduled(controller, env, ctx): Promise<void> {
		const log = createLogger({ trigger: 'cron', cron: controller.cron, scheduledTime: new Date(controller.scheduledTime).toISOString() });
		const urls = parseMonitoredUrls(env.MONITORED_URLS, log);
		ctx.waitUntil(
			runMonitoringCycle(urls, {
				store: getStore(env),
				check: (url) => checkEndpoint(url),
				notify: (message) => sendDiscordAlert(env.DISCORD_WEBHOOK_URL, message),
				log,
			}).catch((error) => log.error('monitoring.cycle_failed', { error })),
		);
	},
} satisfies ExportedHandler<Env>;
