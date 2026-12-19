type Props = { token: string; onToken: (token: string) => void };

/** Admin token input. Unlocks investigations and switches the chat to the admin conversation. */
export function TokenField({ token, onToken }: Props) {
	return (
		<label className="token-field">
			Admin token
			<input type="password" autoComplete="off" value={token} onChange={(e) => onToken(e.target.value)} placeholder="Required to run investigations" />
		</label>
	);
}
