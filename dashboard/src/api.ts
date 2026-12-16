import type { DashboardData, Investigation } from '../../src/types';

export type { DashboardData, Investigation };

const TOKEN_KEY = 'noa-admin-token';

export const tokenStore = {
	get: () => sessionStorage.getItem(TOKEN_KEY) ?? '',
	set: (token: string) => (token ? sessionStorage.setItem(TOKEN_KEY, token) : sessionStorage.removeItem(TOKEN_KEY)),
};

export class ApiError extends Error {
	constructor(
		public status: number,
		message: string,
	) {
		super(message);
	}
}

async function request<T>(path: string, init: RequestInit = {}, auth = false): Promise<T> {
	const headers = new Headers(init.headers);
	if (init.body) headers.set('Content-Type', 'application/json');
	if (auth) headers.set('Authorization', `Bearer ${tokenStore.get()}`);
	const res = await fetch(path, { ...init, headers });
	const body = (await res.json().catch(() => null)) as ({ error?: string } & T) | null;
	if (!res.ok) throw new ApiError(res.status, body?.error ?? `Request failed (${res.status})`);
	return body as T;
}

export const api = {
	dashboard: () => request<DashboardData>('/api/dashboard'),
	investigation: (id: string) => request<Investigation>(`/api/investigations/${encodeURIComponent(id)}`),
	investigate: (body: { url?: string; question?: string }) =>
		request<{ investigation: Investigation }>('/api/investigate', { method: 'POST', body: JSON.stringify(body) }, true),
	followUp: (id: string, question: string) =>
		request<{ answer: string; messages: Investigation['messages'] }>(
			`/api/investigations/${encodeURIComponent(id)}/messages`,
			{ method: 'POST', body: JSON.stringify({ question }) },
			true,
		),
	runMonitoring: () => request<{ summary: unknown }>('/api/monitoring/run', { method: 'POST' }, true),
};
