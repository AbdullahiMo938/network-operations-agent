import { z } from 'zod';

export const MAX_BODY_BYTES = 16 * 1024;

const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|0\.0\.0\.0|\[?::1\]?)$/i;

/** Normalise user input into a public http(s) URL, or throw. Bare domains get https://. */
export function normaliseTargetUrl(input: string): string {
	let value = input.trim().replace(/[.,;:!?)]+$/, '');
	if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `https://${value}`;
	const url = new URL(value);
	if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http and https URLs can be checked');
	if (url.username || url.password) throw new Error('URLs with credentials are not allowed');
	if (PRIVATE_HOST.test(url.hostname)) throw new Error('Private or local addresses cannot be checked');
	if (!url.hostname.includes('.')) throw new Error('URL must have a public hostname');
	return url.toString();
}

const targetUrl = z
	.string()
	.trim()
	.min(1)
	.max(2048)
	.transform((value, ctx) => {
		try {
			return normaliseTargetUrl(value);
		} catch (error) {
			ctx.addIssue({ code: 'custom', message: error instanceof Error ? error.message : 'Invalid URL' });
			return z.NEVER;
		}
	});

const question = z.string().trim().min(1, 'Question must not be empty').max(1000, 'Question must be at most 1000 characters');

export const InvestigationIdSchema = z.string().regex(/^inv-[a-z0-9-]{6,64}$/i, 'Invalid investigation id');

export const VisitorSessionSchema = z.uuid('Invalid chat session');

export const AskSchema = z.object({ message: question, investigationId: InvestigationIdSchema.optional() }).strict();
export const CheckSchema = z.object({ url: targetUrl }).strict();
export const InvestigateSchema = z
	.object({
		url: targetUrl.optional(),
		question: question.optional(),
	})
	.strict();
export const ResolveIncidentSchema = z.object({ url: z.string().trim().min(1).max(2048) }).strict();
export const FollowUpSchema = z.object({ question }).strict();

export class HttpError extends Error {
	constructor(
		public status: number,
		message: string,
		public details?: unknown,
	) {
		super(message);
		this.name = 'HttpError';
	}
}

/** Read and validate a JSON body: content type, size limit, JSON syntax and schema. */
export async function parseJsonBody<T extends z.ZodType>(request: Request, schema: T): Promise<z.infer<T>> {
	const contentType = request.headers.get('content-type') ?? '';
	if (!contentType.toLowerCase().includes('application/json')) {
		throw new HttpError(415, 'Content-Type must be application/json');
	}
	const declared = Number(request.headers.get('content-length') ?? '0');
	if (declared > MAX_BODY_BYTES) throw new HttpError(413, `Request body must be at most ${MAX_BODY_BYTES} bytes`);

	const text = await request.text();
	if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
		throw new HttpError(413, `Request body must be at most ${MAX_BODY_BYTES} bytes`);
	}

	let data: unknown;
	try {
		data = text ? JSON.parse(text) : {};
	} catch {
		throw new HttpError(400, 'Request body is not valid JSON');
	}

	const result = schema.safeParse(data);
	if (!result.success) {
		throw new HttpError(
			400,
			'Request validation failed',
			result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
		);
	}
	return result.data;
}
