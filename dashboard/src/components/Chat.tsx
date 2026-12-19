import { useEffect, useRef, useState } from 'react';
import { api, errorMessage, type ChatTurn } from '../api';
import { Markdown } from './Markdown';

type Props = {
	/** Optional: with the admin token this is the admin conversation, without it a private, limited demo chat. */
	token: string;
	/** Questions can trigger live checks and investigations, so refresh the dashboard afterwards. */
	onAnswered: () => void;
};

const EXAMPLES = ['Is cloudflare.com online?', 'Which website is slowest?', 'Show me the incident history'];

/** Chat with the agent. The history lives in the Durable Object, so it survives reloads and deploys. */
export function Chat({ token, onAnswered }: Props) {
	const [messages, setMessages] = useState<ChatTurn[]>([]);
	const [input, setInput] = useState('');
	const [pending, setPending] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const log = useRef<HTMLDivElement>(null);
	const isAdmin = token.trim().length > 0;

	// Load the stored history, and switch conversation when a token is entered (debounced while typing).
	useEffect(() => {
		setMessages([]);
		setError(null);
		let cancelled = false;
		const timer = setTimeout(() => {
			api
				.chatHistory()
				.then((r) => !cancelled && setMessages(r.messages))
				.catch((e) => !cancelled && setError(errorMessage(e)));
		}, isAdmin ? 400 : 0);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [token, isAdmin]);

	useEffect(() => {
		log.current?.scrollTo({ top: log.current.scrollHeight });
	}, [messages, pending]);

	const send = async (text: string) => {
		const message = text.trim();
		if (!message || pending) return;
		setPending(message);
		setInput('');
		setError(null);
		const askedAt = new Date().toISOString();
		try {
			const { answer } = await api.ask(message);
			setMessages((m) => [...m, { role: 'user', content: message, at: askedAt }, { role: 'assistant', content: answer, at: new Date().toISOString() }]);
			onAnswered();
		} catch (e) {
			setError(errorMessage(e));
			setInput(message);
		} finally {
			setPending(null);
		}
	};

	const clear = async () => {
		if (!window.confirm('Delete the saved chat history?')) return;
		try {
			await api.clearChat();
			setMessages([]);
			setError(null);
		} catch (e) {
			setError(errorMessage(e));
		}
	};

	return (
		<>
			<div className="chat-head">
				<h2>Ask the agent</h2>
				{messages.length > 0 && (
					<button className="small-button" onClick={clear} disabled={pending !== null}>
						Clear history
					</button>
				)}
			</div>
			<p className="muted small chat-note">
				{isAdmin
					? 'Using the admin conversation.'
					: 'Demo chat: no sign-in needed. Covers the monitored websites, with a daily message limit. Your conversation is private to this browser and kept for 7 days.'}
			</p>

			<div className="chat chat-log" ref={log} role="log" aria-label="Chat history" tabIndex={0}>
				{messages.length === 0 && !pending && (
					<p className="muted">Ask about website status, incidents or performance. The agent remembers the conversation.</p>
				)}
				{messages.map((m, i) => (
					<Message key={i} role={m.role} content={m.content} />
				))}
				{pending && (
					<>
						<Message role="user" content={pending} />
						<p className="muted">Thinking…</p>
					</>
				)}
			</div>
			{error && (
				<p className="error" role="alert">
					⚠ {error}
				</p>
			)}

			{messages.length === 0 && (
				<div className="examples">
					{EXAMPLES.map((q) => (
						<button key={q} className="small-button" onClick={() => send(q)} disabled={pending !== null}>
							{q}
						</button>
					))}
				</div>
			)}
			<form
				className="follow-form"
				onSubmit={(e) => {
					e.preventDefault();
					send(input);
				}}
			>
				<input
					aria-label="Message"
					value={input}
					maxLength={1000}
					onChange={(e) => setInput(e.target.value)}
					placeholder="Ask a question…"
				/>
				<button type="submit" disabled={pending !== null || !input.trim()}>
					Send
				</button>
			</form>
		</>
	);
}

function Message({ role, content }: Pick<ChatTurn, 'role' | 'content'>) {
	return (
		<div className={`msg ${role}`}>
			<span className="who">{role === 'user' ? 'You' : 'Agent'}</span>
			{role === 'assistant' ? <Markdown text={content} /> : <p>{content}</p>}
		</div>
	);
}
