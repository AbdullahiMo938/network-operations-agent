import { HttpError } from './validation';

/** Compare two strings in constant time by comparing their SHA-256 digests byte by byte. */
export async function timingSafeEqualStrings(a: string, b: string): Promise<boolean> {
	const enc = new TextEncoder();
	const [da, db] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
	const x = new Uint8Array(da);
	const y = new Uint8Array(db);
	let diff = 0;
	for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
	return diff === 0;
}

/**
 * Require `Authorization: Bearer <ADMIN_API_TOKEN>`.
 * Fails closed: if the secret is not configured, protected endpoints are disabled (503).
 */
export async function requireAdmin(request: Request, configuredToken: string | undefined): Promise<void> {
	if (!configuredToken || configuredToken.length < 16) {
		throw new HttpError(503, 'Protected endpoints are disabled: ADMIN_API_TOKEN is not configured');
	}
	const header = request.headers.get('authorization') ?? '';
	const match = /^Bearer\s+(.+)$/i.exec(header);
	if (!match || !(await timingSafeEqualStrings(match[1].trim(), configuredToken))) {
		throw new HttpError(401, 'Missing or invalid API token');
	}
}
