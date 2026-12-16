import { Fragment, type ReactNode } from 'react';

/**
 * Minimal, safe renderer for the AI's markdown (headings, bold, inline code, bullet and numbered lists).
 * Builds React elements only — never innerHTML — so model output cannot inject markup.
 */
export function Markdown({ text }: { text: string }) {
	const blocks: ReactNode[] = [];
	let list: { ordered: boolean; items: ReactNode[] } | null = null;

	const flush = () => {
		if (!list) return;
		const items = list.items.map((item, i) => <li key={i}>{item}</li>);
		blocks.push(list.ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>);
		list = null;
	};

	for (const raw of text.split('\n')) {
		const line = raw.trimEnd();
		const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
		const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
		const heading = /^#{1,6}\s+(.*)$/.exec(line) ?? /^\*\*([^*]+)\*\*:?$/.exec(line.trim());

		if (bullet || numbered) {
			const ordered = Boolean(numbered);
			if (!list || list.ordered !== ordered) {
				flush();
				list = { ordered, items: [] };
			}
			list.items.push(inline((bullet ?? numbered)![1]));
			continue;
		}
		flush();
		if (!line.trim()) continue;
		if (heading) blocks.push(<h5 key={blocks.length}>{inline(heading[1])}</h5>);
		else blocks.push(<p key={blocks.length}>{inline(line)}</p>);
	}
	flush();
	return <div className="md">{blocks}</div>;
}

function inline(text: string): ReactNode {
	return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
		if (/^\*\*[^*]+\*\*$/.test(part)) return <strong key={i}>{part.slice(2, -2)}</strong>;
		if (/^`[^`]+`$/.test(part)) return <code key={i}>{part.slice(1, -1)}</code>;
		return <Fragment key={i}>{part.replace(/\*(\S[^*]*)\*/g, '$1')}</Fragment>;
	});
}
