type Props = { token: string; onToken: (token: string) => void };

/** Admin token input, shared by the chat and the investigations panel. */
export function TokenField({ token, onToken }: Props) {
	return (
		<label className="token-field">
			Admin token
			<input type="password" autoComplete="off" value={token} onChange={(e) => onToken(e.target.value)} placeholder="Required to use the AI features" />
		</label>
	);
}
