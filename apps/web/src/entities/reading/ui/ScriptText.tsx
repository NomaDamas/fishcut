// A script line with its 덧붙인 읽기 (glossary, #2168): the caption text stays as written, and each stretch that is read
// differently is underlined with the spoken form above it in small secondary text (furigana style). The stretch is a
// button: it opens a small editor for the spoken form, set for this video only (`script.set_reading`) or added to
// 내 읽기 사전. The spans come from core's `readingSpans`, the synthesis's own rule. A Latin-letter word that no reading
// covers (core's `unreadWords`, which stops the narration, #2193) is marked "읽기 없음" the same way, and the editor
// starts empty: the person types the Korean the voice is given for it.
import { type ReactNode, useState } from "react";
import { onRemoteAddress } from "@/shared/lib/settings-nav.ts";
import { Button, Popover, Radio, RadioGroup } from "@/shared/ui";
import {
	type ReadingLayer,
	type ReadingScope,
	readingScopes,
	type ScriptReadings,
	setUserReading,
} from "../model/readings.ts";
import s from "./ScriptText.module.css";

const key = (written: string) =>
	written.trim().toLowerCase().split(/\s+/).join(" ");

export interface ScriptTextProps {
	text: string;
	readings: ScriptReadings;
	/** Sets (or, with `spoken` undefined, removes) this video's reading of `written`; the page applies `script.set_reading`. */
	onProject?(written: string, spoken: string | undefined): void | Promise<void>;
	/** Only show the readings (a list that is itself one control, like the review list's listbox, holds no buttons). */
	readOnly?: boolean;
	className?: string;
}

/** What stands above a Latin-letter word that has no reading (the editor starts empty). */
const UNREAD = "읽기 없음";

const LAYER_NAME: { [layer in ReadingLayer]: string } = {
	project: "이 영상의 읽기",
	user: "내 읽기 사전",
	dictionary: "읽기 사전",
};

export function ScriptText({
	text,
	readings,
	onProject,
	readOnly = false,
	className,
}: ScriptTextProps) {
	// the stretches read differently and the words with no reading do not overlap: a covered word is never unread
	const marks = [
		...readings.spansOf(text).map((span) => ({ ...span, unread: false })),
		...readings
			.unreadOf(text)
			.map((w) => ({ ...w, spoken: UNREAD, unread: true })),
	].sort((a, b) => a.start - b.start);
	if (marks.length === 0) return <span className={className}>{text}</span>;
	const parts: ReactNode[] = [];
	let at = 0;
	for (const span of marks) {
		if (span.start > at) parts.push(text.slice(at, span.start));
		const layer = span.unread ? undefined : readings.layerOf(span.written);
		if (readOnly)
			parts.push(
				<ruby
					key={`${span.start}:${span.end}`}
					className={`${s.ruby} ${s.word}${span.unread ? ` ${s.unread}` : ""}`}
					title={
						span.unread
							? `${span.written}: 읽는 소리가 없습니다`
							: `${span.written}: ${span.spoken}으로 읽습니다`
					}
				>
					{span.written}
					<rp>(</rp>
					<rt className={s.rt}>{span.spoken}</rt>
					<rp>)</rp>
				</ruby>,
			);
		else
			parts.push(
				<ReadingWord
					key={`${span.start}:${span.end}`}
					written={span.written}
					spoken={span.spoken}
					layer={layer}
					unread={span.unread}
					readings={readings}
					{...(onProject ? { onProject } : {})}
				/>,
			);
		at = span.end;
	}
	if (at < text.length) parts.push(text.slice(at));
	return (
		<span
			className={`${s.text}${className ? ` ${className}` : ""}`}
			data-testid="script-text-annotated"
		>
			{parts}
		</span>
	);
}

function ReadingWord({
	written,
	spoken,
	layer,
	unread,
	readings,
	onProject,
}: {
	written: string;
	spoken: string;
	layer: ReadingLayer | undefined;
	/** The word has no reading yet: `spoken` is the marker, not a reading. */
	unread: boolean;
	readings: ScriptReadings;
	onProject?: ScriptTextProps["onProject"];
}) {
	const label = unread
		? `${written}, 읽는 소리가 없습니다. 눌러서 읽는 소리 정하기`
		: `${written}, ${spoken}으로 읽습니다. 눌러서 읽는 소리 고치기`;
	return (
		<Popover
			face={
				<ruby className={s.ruby}>
					{written}
					<rp>(</rp>
					<rt className={s.rt}>{spoken}</rt>
					<rp>)</rp>
				</ruby>
			}
			label={label}
			title={`${label}${layer ? ` (${LAYER_NAME[layer]})` : ""}`}
			className={unread ? `${s.word} ${s.unread}` : s.word}
			align="start"
			float
			data-testid={unread ? "reading-word-unread" : "reading-word"}
		>
			{(close) => (
				<ReadingEditor
					written={written}
					spoken={unread ? "" : spoken}
					unread={unread}
					layer={layer}
					readings={readings}
					close={close}
					{...(onProject ? { onProject } : {})}
				/>
			)}
		</Popover>
	);
}

function ReadingEditor({
	written,
	spoken,
	unread,
	layer,
	readings,
	onProject,
	close,
}: {
	written: string;
	spoken: string;
	unread: boolean;
	layer: ReadingLayer | undefined;
	readings: ScriptReadings;
	onProject?: ScriptTextProps["onProject"];
	close(): void;
}) {
	const [value, setValue] = useState(spoken);
	// the remote address cannot write 내 읽기 사전 (the daemon takes that on the Mac only): it offers this video only
	const { scopes, initial } = readingScopes({
		remote: onRemoteAddress(window.location),
		canProject: onProject !== undefined,
		layer,
	});
	const [scope, setScope] = useState<ReadingScope>(initial);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const here = readings[scope].some((r) => key(r.written) === key(written));
	const send = async (next: string | undefined) => {
		setBusy(true);
		setError(null);
		try {
			if (scope === "project") await onProject?.(written, next);
			else await setUserReading(readings.language, written, next);
			close();
		} catch (e) {
			setError(
				e instanceof Error ? e.message : "읽는 소리를 저장하지 못했습니다.",
			);
			setBusy(false);
		}
	};
	const next = value.trim();
	return (
		<form
			className={s.editor}
			data-testid="reading-editor"
			onSubmit={(e) => {
				e.preventDefault();
				if (next !== "" && !busy) void send(next);
			}}
		>
			<p className={s.written}>
				<b>{written}</b>
				{layer ? <span className={s.layer}>{LAYER_NAME[layer]}</span> : null}
			</p>
			<label className={s.field}>
				<span>읽는 소리</span>
				<input
					className="insp-input"
					data-testid="reading-input"
					value={value}
					onChange={(e) => setValue(e.target.value)}
				/>
			</label>
			{unread ? (
				<p className={s.hint}>
					한국어 공식 표기를 적습니다. 영어 그대로 읽어도 되면 같은 글자를
					적습니다.
				</p>
			) : null}
			{/* one scope (the remote address) needs no choice */}
			{scopes.length > 1 ? (
				<RadioGroup
					className={s.scope}
					aria-label="적용 범위"
					value={scope}
					onValueChange={setScope}
				>
					{scopes.includes("project") ? (
						<label className={s.choice}>
							<Radio value="project" data-testid="reading-scope-project" />
							<span>이 영상에만</span>
						</label>
					) : null}
					{scopes.includes("user") ? (
						<label className={s.choice}>
							<Radio value="user" data-testid="reading-scope-user" />
							<span>사전에 추가</span>
						</label>
					) : null}
				</RadioGroup>
			) : null}
			{error ? (
				<p className={s.error} role="alert">
					{error}
				</p>
			) : null}
			<div className={s.actions}>
				{here ? (
					<Button
						data-testid="reading-remove"
						disabled={busy}
						onClick={() => void send(undefined)}
					>
						이 읽기 지우기
					</Button>
				) : null}
				<Button
					variant="primary"
					type="submit"
					data-testid="reading-save"
					disabled={busy || next === "" || next === spoken}
				>
					저장
				</Button>
			</div>
		</form>
	);
}
