// 내 메모 under an analysis' 출처 (#2859): written while the video is looked at, saved by its button or ⌘Enter. What is
// typed and not saved is the candidate's draft (`memo-drafts.ts`), the one 레퍼런스 찾기 keeps. The remote address saves
// nothing (#2135): it shows a stored memo and has no place without one.
import type { ProjectSource } from "@fishcut/core/protocol";
import { useEffect, useRef, useState } from "react";
import { errorMessage, useUnsentInput } from "@/shared/lib";
import { Button, LoaderIcon, Skeleton, SkeletonBlock } from "@/shared/ui";
import {
	keepDraft,
	MEMO_LIMIT,
	openingText,
	readMemo,
	saveMemo,
	unsavedMemo,
} from "../lib/analysis-memo.ts";
import { writeMemoDraft } from "../lib/memo-drafts.ts";
import s from "./AnalysisPage.module.css";

type Read =
	| { kind: "reading" }
	| { kind: "failed"; message: string }
	/** `stored` is "" for a link that has no memo, whether or not it is a candidate. */
	| { kind: "read"; stored: string };

export function AnalysisMemo({
	source,
	remote,
}: {
	source: ProjectSource;
	remote: boolean;
}) {
	const id = source.video_id;
	const [read, setRead] = useState<Read>({ kind: "reading" });
	const [text, setText] = useState("");
	// the text as it is now, for a save that answers after more was typed or after the rail moved to another analysis
	const latest = useRef(text);
	const show = (next: string) => {
		latest.current = next;
		setText(next);
	};
	const [saving, setSaving] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	/** The stored memo another window or the CLI wrote since this one was read: the person picks. */
	const [theirs, setTheirs] = useState<string | null>(null);
	const field = useRef<HTMLTextAreaElement>(null);

	const reading = read.kind === "reading";
	useEffect(() => {
		if (!reading) return;
		let live = true;
		readMemo(id, remote).then(
			(notes) => {
				if (!live) return;
				const stored = notes ?? "";
				latest.current = remote ? stored : openingText(id, stored);
				setText(latest.current);
				setRead({ kind: "read", stored });
			},
			(error) => {
				if (live) setRead({ kind: "failed", message: errorMessage(error) });
			},
		);
		return () => {
			live = false;
		};
	}, [id, remote, reading]);

	const stored = read.kind === "read" ? read.stored : null;
	const unsaved = !remote && unsavedMemo(stored, text);
	useUnsentInput(unsaved);

	const write = (next: string) => {
		show(next);
		keepDraft(id, next, stored);
	};
	const save = async (base: string) => {
		const sent = latest.current;
		setSaving(true);
		setFailure(null);
		try {
			const result = await saveMemo({ id, source, text: sent, base });
			if (result.kind === "changed") {
				setRead({ kind: "read", stored: result.stored });
				setTheirs(result.stored);
				return;
			}
			const now = latest.current;
			// more typed while saving stays, as the draft it is
			keepDraft(id, now === sent ? result.notes : now, result.notes);
			if (now === sent) show(result.notes);
			setRead({ kind: "read", stored: result.notes });
			setTheirs(null);
		} catch (error) {
			setFailure(errorMessage(error));
		} finally {
			setSaving(false);
		}
	};
	const takeTheirs = (notes: string) => {
		writeMemoDraft(id, null);
		show(notes);
		setTheirs(null);
		field.current?.focus();
	};

	if (remote && (read.kind === "reading" || stored === "")) return null;
	return (
		<section
			className={s.part}
			aria-labelledby="analysis-memo-title"
			data-testid="analysis-memo"
		>
			<h2 className={s.head} id="analysis-memo-title">
				내 메모
			</h2>
			{read.kind === "reading" ? (
				<Skeleton label="내 메모 불러오는 중" className={s.memoWaiting}>
					<SkeletonBlock height={72} />
				</Skeleton>
			) : read.kind === "failed" ? (
				<>
					<p className={s.quiet} role="alert">
						{read.message}
					</p>
					<Button
						className={s.again}
						onClick={() => setRead({ kind: "reading" })}
					>
						다시 읽기
					</Button>
				</>
			) : remote ? (
				<p className={s.memoText}>{read.stored}</p>
			) : (
				<>
					<textarea
						ref={field}
						className={s.memo}
						aria-labelledby="analysis-memo-title"
						placeholder="왜 담았는지, 무엇을 따라 할지"
						maxLength={MEMO_LIMIT}
						value={text}
						onChange={(event) => write(event.target.value)}
						onKeyDown={(event) => {
							// Enter in the middle of a Korean syllable belongs to the input method
							if (event.nativeEvent.isComposing || event.keyCode === 229)
								return;
							if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey))
								return;
							event.preventDefault();
							if (!saving && theirs === null && unsaved) void save(read.stored);
						}}
					/>
					{theirs === null ? (
						<div className={s.memoActions}>
							<Button
								data-testid="analysis-memo-save"
								disabled={saving || !unsaved}
								focusableWhenDisabled
								aria-busy={saving}
								icon={saving ? <LoaderIcon size={14} spinning /> : undefined}
								onClick={() => void save(read.stored)}
							>
								메모 저장
							</Button>
							{unsaved && (
								<small role="status" data-testid="analysis-memo-unsaved">
									저장하지 않은 메모
								</small>
							)}
						</div>
					) : (
						<div className={s.changed} data-testid="analysis-memo-changed">
							<p role="alert">
								{theirs
									? "다른 곳에서 메모가 바뀌었습니다."
									: "다른 곳에서 메모를 지웠습니다."}
							</p>
							{theirs && <p className={s.memoText}>{theirs}</p>}
							<div className={s.memoActions}>
								<Button
									disabled={saving}
									focusableWhenDisabled
									aria-busy={saving}
									icon={saving ? <LoaderIcon size={14} spinning /> : undefined}
									onClick={() => {
										field.current?.focus();
										void save(theirs);
									}}
								>
									내 글로 저장
								</Button>
								<Button disabled={saving} onClick={() => takeTheirs(theirs)}>
									저장된 메모로 바꾸기
								</Button>
							</div>
						</div>
					)}
					{failure && (
						<p className="warn" role="alert">
							{failure}
						</p>
					)}
				</>
			)}
		</section>
	);
}
