// What a person does with a whole video from its page on a phone (#2714): its name, 완료, and the lists. The lines stand in the
// page's ⋯ menu; the name and 목록에서 빼기 open a sheet of their own. A move to 완료 asks nothing, since the line that says it
// is done takes it back too. Taking the video out of the lists does ask: a phone cannot put it back.
// Only the Tailscale address has these: the daemon takes the two requests from a device the Mac allowed, and the paired
// phone's port has neither.
import { type FormEvent, useEffect, useRef, useState } from "react";
import { closeVideo, isDone } from "@/entities/project";
import { daemon, type ProjectSummary } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { useWork } from "@/shared/lib/use-work.ts";
import {
	CheckIcon,
	EyeOffIcon,
	PhoneButton,
	PhoneRow,
	PhoneRule,
	PhoneSheet,
	TextIcon,
	UndoIcon,
	usePhoneNotice,
} from "@/shared/ui";
import s from "./PhoneVideoMenu.module.css";

/** The lists the video stands in, as the app keeps them. */
export interface PhoneLists {
	/** The open projects; null until the list was read. */
	rows: readonly ProjectSummary[] | null;
	/** Why the last read of the list failed, or null. */
	error: string | null;
	/** The card of the page's project: its own, or that of the video it is a version of. */
	card: ProjectSummary | undefined;
	read(): Promise<void>;
	/** 모든 영상, on its 완료 tab. */
	onDone(): void;
	/** The video has left the lists: there is no page for it any more. */
	onRemoved(video: ProjectSummary): void;
}

export type PhoneVideoAsk = "name" | "remove";

/** The app reads no list while a video's page is open: what is asked about the lists is asked of a new one. */
function useFreshLists({ read }: PhoneLists): void {
	useEffect(() => void read(), [read]);
}

/** The work of a sheet's button. A failure is said in the sheet, or where a success is said once the sheet is gone. */
function useSheetWork() {
	const notify = usePhoneNotice();
	const { busy, error, run } = useWork();
	const here = useRef(true);
	useEffect(() => {
		here.current = true;
		return () => {
			here.current = false;
		};
	}, []);
	return {
		busy,
		error,
		run: (work: () => Promise<void>) =>
			run(async () => {
				try {
					await work();
				} catch (failure) {
					if (!here.current)
						notify({ text: errorMessage(failure), failed: true });
					throw failure;
				}
			}),
	};
}

export function PhoneVideoRows({
	video,
	lists,
	onAsk,
	onClose,
}: {
	/** The card, or the page's own project while the list is not read. */
	video: ProjectSummary;
	lists: PhoneLists;
	onAsk(ask: PhoneVideoAsk): void;
	onClose(): void;
}) {
	const notify = usePhoneNotice();
	useFreshLists(lists);
	const done = isDone(video);
	const put = async (
		state: "done" | "active" | "auto",
		said: Parameters<typeof notify>[0],
	) => {
		try {
			await daemon.setProjectDone(video.id, state);
			notify(said);
		} catch (error) {
			notify({ text: errorMessage(error), failed: true });
		}
		void lists.read();
	};
	const back = (state: "active" | "auto") =>
		void put(state, { text: "진행 중으로 되돌렸습니다" });
	/** Taking the move back leaves the value there was: none of the person's, unless they had set 진행 중. */
	const before = video.done?.override === "active" ? "active" : "auto";
	return (
		<>
			<PhoneRule />
			<PhoneRow icon={<TextIcon />} onClick={() => onAsk("name")}>
				이름 바꾸기
			</PhoneRow>
			<PhoneRow
				icon={done ? <UndoIcon /> : <CheckIcon />}
				onClick={() => {
					onClose();
					if (done) return back("active");
					void put("done", {
						text: "완료로 옮겼습니다",
						actions: [
							{ label: "되돌리기", onPress: () => back(before) },
							{ label: "완료 보기", onPress: lists.onDone },
						],
					});
				}}
			>
				{done ? "진행 중으로 되돌리기" : "완료로 옮기기"}
			</PhoneRow>
			<PhoneRow icon={<EyeOffIcon />} onClick={() => onAsk("remove")}>
				목록에서 빼기
			</PhoneRow>
			<PhoneRule />
		</>
	);
}

export function PhoneRenameSheet({
	projectId,
	name,
	titled,
	onClose,
}: {
	projectId: string;
	name: string;
	/** The phone shows the title written in the video, not this name. */
	titled: boolean;
	onClose(): void;
}) {
	const notify = usePhoneNotice();
	const [draft, setDraft] = useState(name);
	const { busy, error, run } = useSheetWork();
	const next = draft.trim();
	const save = (event: FormEvent) => {
		event.preventDefault();
		if (busy || !next) return;
		if (next === name) return onClose();
		void run(async () => {
			await daemon.renameProject(projectId, next);
			onClose();
			notify({ text: "이름을 바꿨습니다" });
		});
	};
	return (
		<PhoneSheet
			title="이름 바꾸기"
			onClose={onClose}
			data-testid="phone-rename"
		>
			<form className={s.form} onSubmit={save}>
				<input
					aria-label="영상 이름"
					value={draft}
					autoComplete="off"
					spellCheck={false}
					enterKeyHint="done"
					data-autofocus
					onFocus={(event) => event.currentTarget.select()}
					// the sheet leaves Escape to a text field, so the field closes it
					onKeyDown={(event) => {
						if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
						event.preventDefault();
						onClose();
					}}
					onChange={(event) => setDraft(event.currentTarget.value)}
				/>
				{titled && (
					<p>
						영상에 적힌 제목은 그대로입니다. 이 이름은 Mac의 목록과 이 화면의
						제목 아래에 보입니다.
					</p>
				)}
				{error && <p role="alert">{error}</p>}
				<PhoneButton type="submit" variant="primary" disabled={busy || !next}>
					저장
				</PhoneButton>
			</form>
		</PhoneSheet>
	);
}

export function PhoneRemoveSheet({
	video,
	title,
	lists,
	working,
	onBusy,
	onClose,
}: {
	video: ProjectSummary;
	title: string;
	lists: PhoneLists;
	/** A turn runs in the page's project: the daemon would refuse. */
	working: boolean;
	/** The video is on its way out: the page is about to lose it. */
	onBusy(busy: boolean): void;
	onClose(): void;
}) {
	const notify = usePhoneNotice();
	useFreshLists(lists);
	const { busy, error, run } = useSheetWork();
	// only the list says which versions go with the video
	const { rows } = lists;
	const why = working
		? "아직 이 영상에서 작업 중입니다. 끝난 뒤에 뺄 수 있습니다."
		: video.saved_revision !== video.revision || video.last_save_error
			? "저장하지 못한 변경이 있어 목록에서 뺄 수 없습니다."
			: (rows === null && lists.error) || undefined;
	return (
		<PhoneSheet
			title="목록에서 뺄까요?"
			onClose={onClose}
			data-testid="phone-remove"
		>
			<div className={s.form}>
				<p>
					Mac과 휴대폰의 목록에서 「{title}」 영상을 뺍니다. 파일은 지우지
					않습니다.
				</p>
				<p>다시 넣는 일은 Mac에서만 할 수 있습니다.</p>
				{(error ?? why) && <p role="alert">{error ?? why}</p>}
				<PhoneButton
					variant="primary"
					disabled={busy || why !== undefined || rows === null}
					onClick={() =>
						void run(async () => {
							onBusy(true);
							try {
								await closeVideo(rows ?? [], video);
							} catch (failure) {
								onBusy(false);
								throw failure;
							}
							notify({ text: "목록에서 뺐습니다" });
							lists.onRemoved(video);
						})
					}
				>
					목록에서 빼기
				</PhoneButton>
				{/* what is on its way to the Mac cannot be called back */}
				<PhoneButton disabled={busy} onClick={onClose}>
					취소
				</PhoneButton>
			</div>
		</PhoneSheet>
	);
}
