import { Lexer, type MarkedToken, type Token } from "marked";
import { Fragment, memo, type ReactNode } from "react";
import styles from "./AssistantReply.module.css";

// The lexer supplies structure only. React escapes all text, including HTML written by a model.
function content(tokens: Token[]): ReactNode {
	let offset = 0;
	return tokens.map((token) => {
		const start = offset;
		offset += token.raw.length;
		// No lexer extensions are registered, so every token is a built-in MarkedToken.
		return <Fragment key={start}>{renderToken(token as MarkedToken)}</Fragment>;
	});
}

function renderToken(token: MarkedToken): ReactNode {
	switch (token.type) {
		case "space":
		case "def":
			return null;
		case "paragraph":
			return <p>{content(token.tokens)}</p>;
		case "heading":
			return <h3>{content(token.tokens)}</h3>;
		case "strong":
			return <strong>{content(token.tokens)}</strong>;
		case "em":
			return <em>{content(token.tokens)}</em>;
		case "del":
			return <del>{content(token.tokens)}</del>;
		case "escape":
			return token.text;
		case "br":
			return <br />;
		case "hr":
			return <hr />;
		case "blockquote":
			return <blockquote>{content(token.tokens)}</blockquote>;
		case "list":
			return token.ordered ? (
				<ol start={token.start || 1}>{content(token.items)}</ol>
			) : (
				<ul>{content(token.items)}</ul>
			);
		case "list_item":
			return <li>{content(token.tokens)}</li>;
		case "checkbox":
			return token.checked ? "[x] " : "[ ] ";
		case "codespan":
			return <code>{token.text}</code>;
		case "code":
			return (
				<pre>
					<code>{token.text}</code>
				</pre>
			);
		case "link":
			return /^https?:\/\//i.test(token.href) ? (
				<a href={token.href} target="_blank" rel="noopener noreferrer">
					{content(token.tokens)}
				</a>
			) : (
				token.raw
			);
		case "text":
			return token.tokens ? content(token.tokens) : token.text;
		case "table":
			return (
				<div className={styles.table}>
					<table>
						<thead>
							<tr>
								{token.header.map((cell, index) => (
									// biome-ignore lint/suspicious/noArrayIndexKey: table cells keep their column order as the reply streams.
									<th key={index} scope="col">
										{content(cell.tokens)}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{token.rows.map((row, index) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: model output contains ordered rows without IDs.
								<tr key={index}>
									{row.map((cell, column) => (
										// biome-ignore lint/suspicious/noArrayIndexKey: columns follow the header.
										<td key={column}>{content(cell.tokens)}</td>
									))}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			);
		default:
			return token.raw;
	}
}

export const AssistantReply = memo(function AssistantReply({
	text,
}: {
	text: string;
}) {
	let body: ReactNode;
	try {
		body = content(Lexer.lex(text, { gfm: true, breaks: true }));
	} catch {
		// A partial or unusually nested reply must not prevent editing the video.
		body = <p>{text}</p>;
	}
	return <div className={styles.reply}>{body}</div>;
});
