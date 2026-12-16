// Structured JSON logging. Workers Logs (observability) indexes JSON fields, so every
// log line is a single JSON object with a level, an event name and context fields.

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const SENSITIVE_KEY = /token|secret|password|authorization|webhook|api[-_]?key|cookie/i;

export type Logger = {
	debug(event: string, fields?: Record<string, unknown>): void;
	info(event: string, fields?: Record<string, unknown>): void;
	warn(event: string, fields?: Record<string, unknown>): void;
	error(event: string, fields?: Record<string, unknown>): void;
	child(fields: Record<string, unknown>): Logger;
};

/** Replaces values of sensitive-looking keys and serialises Errors, recursively. */
export function redact(value: unknown, depth = 0): unknown {
	if (depth > 6) return '[depth limit]';
	if (value instanceof Error) return { name: value.name, message: value.message };
	if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
	if (value && typeof value === 'object') {
		const out: Record<string, unknown> = {};
		for (const [key, v] of Object.entries(value)) {
			out[key] = SENSITIVE_KEY.test(key) ? '[redacted]' : redact(v, depth + 1);
		}
		return out;
	}
	return value;
}

export function createLogger(base: Record<string, unknown> = {}, sink: (line: string, level: LogLevel) => void = defaultSink): Logger {
	const write = (level: LogLevel, event: string, fields: Record<string, unknown> = {}) => {
		const entry = redact({ ...base, ...fields }) as Record<string, unknown>;
		sink(JSON.stringify({ level, event, time: new Date().toISOString(), ...entry }), level);
	};
	return {
		debug: (e, f) => write('debug', e, f),
		info: (e, f) => write('info', e, f),
		warn: (e, f) => write('warn', e, f),
		error: (e, f) => write('error', e, f),
		child: (fields) => createLogger({ ...base, ...fields }, sink),
	};
}

function defaultSink(line: string, level: LogLevel) {
	if (level === 'error') console.error(line);
	else if (level === 'warn') console.warn(line);
	else console.log(line);
}
