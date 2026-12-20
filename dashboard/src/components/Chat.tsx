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
				<h2 id="chat-title">Ask the agent</h2>
				{messages.length > 0 && (
					<button className="text-button" onClick={clear} disabled={pending !== null}>
						Clear history
					</button>
				)}
			</div>

			<div className="transcript" ref={log} role="log" aria-label="Chat history" tabIndex={0}>
				{messages.length === 0 && !pending && (
					<p>It can check the monitored websites, look up past incidents and explain slow responses. It remembers what you asked.</p>
				)}
				{messages.map((m, i) => (
					<Message key={i} role={m.role} content={m.content} />
				))}
				{pending && (
					<>
						<Message role="user" content={pending} />
						<p className="working">Looking into it</p>
					</>
				)}
			</div>
			{error && (
				<p className="error" role="alert">
					{error}
				</p>
			)}

			{messages.length === 0 && (
				<div className="examples">
					{EXAMPLES.map((q) => (
						<button key={q} className="text-button" onClick={() => send(q)} disabled={pending !== null}>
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
					placeholder="Type a question"
				/>
				<button type="submit" disabled={pending !== null || !input.trim()}>
					Send
				</button>
			</form>
			<p className="note">
				{isAdmin ? 'You are in the admin conversation.' : 'No sign-in needed. Messages are limited each day, private to this browser and deleted after 7 days.'}
			</p>
		</>
	);
}

function Message({ role, content }: Pick<ChatTurn, 'role' | 'content'>) {
	return (
		<div className={`msg ${role}`}>
			<span className="visually-hidden">{role === 'user' ? 'You asked:' : 'Agent:'}</span>
			{role === 'assistant' ? <Markdown text={content} /> : <p>{content}</p>}
		</div>
	);
}
