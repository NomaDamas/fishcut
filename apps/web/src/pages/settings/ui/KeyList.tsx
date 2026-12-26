// API keys in the settings (glossary API 키, 연결 확인), shared by the API 키 section (the services' keys), the 무료 소리 and
// 무료 사진, 영상 sections (the key of a search source) and the 게시 section's 고급 설정 (the app secrets of 내 앱 클라이언트).
// A row says what the key is for in plain words, its state and where it was read; everything it can do is in its `…`
// menu. A key that is not there yet has one button, 등록. The key's NAME, how it is checked and the issuing page are in
// the dialog that takes the key.
// The daemon takes a key change on its Unix socket only (a replayed window cookie must not swap a key), so the page cannot
// send one over HTTP:
//   - desktop app: a value typed into a password field goes to the app's main process (preload bridge), which runs the
//     CLI with the value on stdin; the field is emptied at once and no answer carries the value back
//   - plain browser tab: the dialog shows the exact CLI command instead (the value is read from stdin)
// 연결 확인 is one free call to the provider (daemon side; no credential changes); a key with no free call says why.
import type { KeyRow } from "@fishcut/core/providers";
import { useCallback, useEffect, useRef, useState } from "react";
import { type CliHint, daemon, type KeysAnswer, useCli } from "@/shared/api";
import {
	canManageKeys,
	clockText,
	errorMessage,
	removeKey,
	saveKey,
} from "@/shared/lib";
import { whileLive } from "@/shared/lib/while-live.ts";
import {
	Button,
	LoaderIcon,
	type MenuEntry,
	separator,
	YoutubeTerms,
} from "@/shared/ui";
import { SettingDialog, TerminalCommand } from "./SettingDialog.tsx";
import { RowMenu, SettingRow } from "./SettingRow.tsx";

const SOURCE = {
	keychain: "키체인에 저장됨",
	environment: "환경 변수에서 읽음",
} as const;

/** The key of YouTube API Services; where it is taken and its row show the YouTube terms (#1243). */
const YOUTUBE_KEY = "YOUTUBE_DATA_API_KEY";

type Badge = { state: string; text: string };

/** The state of a key: 연결됨 / 확인 실패 (KeyFailure says why) / 등록 안 됨 / 등록됨(확인 안 함). */
export function badgeOf(k: KeyRow): Badge {
	if (!k.present) return { state: "missing", text: "등록 안 됨" };
	if (k.last?.state === "connected")
		return { state: "connected", text: "연결됨" };
	if (k.last) return { state: "failed", text: "확인 실패" };
	return { state: "registered", text: "등록됨(확인 안 함)" };
}

/** Why the last check of a key failed: a line of its own under the row's description, for it can be a whole sentence. */
export function KeyFailure({ k, keys }: { k: KeyRow; keys: Keys }) {
	const checking = keys.busy === k.name || keys.busy === "*";
	return badgeOf(k).state === "failed" && !checking ? (
		<span
			className="key-failure warn"
			data-testid={`api-key-${k.name}-failure`}
		>
			{k.last?.message}
		</span>
	) : null;
}

const checkedAt = (iso: string): string =>
	Number.isNaN(Date.parse(iso)) ? "" : clockText(iso);

/** What a dialog calls the key: a label that already says what it is (앱 비밀, 클라이언트 ID) stands alone. */
const keyLabel = (k: KeyRow): string =>
	/(비밀|ID|값)$/.test(k.label) ? k.label : `${k.label} 키`;

/** What a key's dialog does: takes a value (the first or the next one) or removes the saved one. */
type KeyAction = "set" | "remove";

/** The CLI commands of a plain browser tab; the value is read from stdin, so it is on no command line or in `ps`. */
const COMMANDS: Record<
	KeyAction,
	{ line(cli: CliHint, name: string): string; help: string }
> = {
	set: {
		line: (cli, name) => `pbpaste | ${cli.command(`keys set ${name}`)}`,
		help: "브라우저 탭에서는 키를 바꿀 수 없습니다. 키를 복사한 뒤 터미널에서 실행하세요. 값은 표준 입력으로만 읽고 화면, 명령 줄, 기록에 남지 않습니다.",
	},
	remove: {
		line: (cli, name) => cli.command(`keys remove ${name}`),
		help: "브라우저 탭에서는 키를 지울 수 없습니다. 터미널에서 실행하세요.",
	},
};

/**
 * The keys the daemon knows, the calls that change or check them (each answer replaces the list) and the one dialog
 * that is open over them. `openOn` is the name of a key whose dialog opens with the section.
 */
export function useKeys(openOn?: string) {
	const [rows, setRows] = useState<KeyRow[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [dialog, setDialog] = useState<{
		name: string;
		action: KeyAction;
	} | null>(openOn ? { name: openOn, action: "set" } : null);
	const apply = useCallback((answer: KeysAnswer) => setRows(answer.keys), []);
	useEffect(
		() => whileLive(daemon.keys(), apply, (e) => setError(errorMessage(e))),
		[apply],
	);
	const run = async (name: string, call: () => Promise<KeysAnswer>) => {
		setBusy(name);
		setError(null);
		try {
			const answer = await call();
			apply(answer);
			return answer;
		} catch (e) {
			setError(errorMessage(e));
			return null;
		} finally {
			setBusy(null);
		}
	};
	const show = (name: string, action: KeyAction) => {
		setError(null);
		setDialog({ name, action });
	};
	const close = () => {
		setError(null);
		setDialog(null);
	};
	return { rows, error, busy, run, dialog, show, close };
}

export type Keys = ReturnType<typeof useKeys>;

/** The key whose dialog is open. A name that is not in the list (an old address) opens nothing. */
const dialogKey = (keys: Keys): KeyRow | undefined =>
	keys.rows?.find((row) => row.name === keys.dialog?.name);

/** The error of the last call, over the rows; while a dialog is open the dialog says it. */
export function KeysError({ keys, testId }: { keys: Keys; testId: string }) {
	return keys.error && !dialogKey(keys) ? (
		<p className="warn setting-error" role="alert" data-testid={testId}>
			{keys.error}
		</p>
	) : null;
}

/** The end of a key's row, and of the row of a source that needs the key: its state and its menu, or 등록. */
export function KeyControl({ k, keys }: { k: KeyRow; keys: Keys }) {
	const id = `api-key-${k.name}`;
	const busy = keys.busy !== null;
	if (!k.present)
		return (
			<Button
				disabled={busy}
				onClick={() => keys.show(k.name, "set")}
				data-testid={`${id}-register`}
			>
				등록
			</Button>
		);
	const badge = badgeOf(k);
	const checking = keys.busy === k.name;
	// a key nobody has checked yet is not a warning: its badge stays neutral
	const tone = checking || badge.state === "registered" ? "" : badge.state;
	const entries: MenuEntry[] = [
		...(k.check.kind === "http"
			? [{ kind: "item", id: "check", label: "연결 확인" } as const]
			: []),
		{ kind: "item", id: "replace", label: "바꾸기" },
		...(k.removable
			? [
					separator,
					{
						kind: "item",
						id: "remove",
						label: "지우기",
						danger: true,
					} as const,
				]
			: []),
	];
	return (
		<>
			<span className="key-badge" data-state={tone} data-testid={`${id}-badge`}>
				{checking ? "확인 중..." : badge.text}
			</span>
			<RowMenu
				label={keyLabel(k)}
				disabled={busy}
				data-testid={`${id}-menu`}
				entries={entries}
				onPick={(what) => {
					if (what === "check")
						void keys.run(k.name, () => daemon.checkKey(k.name));
					else keys.show(k.name, what === "remove" ? "remove" : "set");
				}}
			/>
		</>
	);
}

function KeyItem({ k, keys }: { k: KeyRow; keys: Keys }) {
	const id = `api-key-${k.name}`;
	return (
		<div
			data-testid={id}
			data-present={k.present}
			data-state={badgeOf(k).state}
		>
			<SettingRow
				name={k.label}
				description={
					<>
						{k.use.ko}
						{k.present && k.source ? (
							<span data-testid={`${id}-source`}>, {SOURCE[k.source]}</span>
						) : null}
						{k.last ? `, ${checkedAt(k.last.checked_at)} 확인` : ""}
						<KeyFailure k={k} keys={keys} />
					</>
				}
			>
				<KeyControl k={k} keys={keys} />
			</SettingRow>
			{k.name === YOUTUBE_KEY && k.present ? (
				<YoutubeTerms kind="key" data-testid={`${id}-youtube-terms`} />
			) : null}
		</div>
	);
}

/** The rows of the keys `only` keeps. */
export function KeyList({
	keys,
	only,
}: {
	keys: Keys;
	only: (k: KeyRow) => boolean;
}) {
	return (keys.rows ?? [])
		.filter(only)
		.map((k) => <KeyItem key={k.name} k={k} keys={keys} />);
}

function OpenKeyDialog({
	k,
	action,
	keys,
}: {
	k: KeyRow;
	action: KeyAction;
	keys: Keys;
}) {
	const desktop = canManageKeys();
	const cli = useCli();
	const busy = keys.busy !== null;
	const field = useRef<HTMLInputElement>(null);
	const [unchanged, setUnchanged] = useState(false);
	const id = `api-key-${k.name}`;
	const setting = action === "set";
	const verb = setting ? (k.present ? "바꾸기" : "등록") : "지우기";
	const change = async (call: ReturnType<typeof saveKey>, failed: string) => {
		const done = await keys.run(k.name, async () => {
			const answer = await call;
			if (!answer.ok) throw new Error(answer.error ?? failed);
			return daemon.keys();
		});
		if (done) keys.close();
	};
	const submit = () => {
		const input = field.current;
		const value = input?.value ?? "";
		if (busy || !input || value.trim() === "") return;
		// the value leaves the page at once, whether or not the daemon takes it
		input.value = "";
		void change(saveKey(k.name, value), "저장하지 못했습니다");
	};
	// after the person ran the command: the dialog goes once the daemon says the key is there, or gone
	const reread = async () => {
		const answer = await keys.run("*", () => daemon.keys());
		const now = answer?.keys.find((row) => row.name === k.name);
		if (!now) return;
		if (setting ? now.present : !now.removable) keys.close();
		else setUnchanged(true);
	};
	return (
		<SettingDialog
			title={`${keyLabel(k)} ${verb}`}
			description={
				setting
					? k.use.ko
					: "이 맥의 키체인에서 지웁니다. 다시 쓰려면 키를 다시 등록해야 합니다."
			}
			onClose={keys.close}
			data-testid={`${id}-dialog`}
			footer={
				<>
					<Button
						{...(setting ? {} : { "data-autofocus": true })}
						onClick={keys.close}
					>
						{desktop ? "취소" : "닫기"}
					</Button>
					{desktop ? (
						setting ? (
							<Button
								variant="primary"
								disabled={busy}
								onClick={submit}
								icon={busy ? <LoaderIcon spinning /> : undefined}
								data-testid={`${id}-save`}
							>
								{busy ? "확인 중..." : verb}
							</Button>
						) : (
							<Button
								className="setting-danger"
								disabled={busy}
								onClick={() =>
									void change(removeKey(k.name), "지우지 못했습니다")
								}
								data-testid={`${id}-remove`}
							>
								{verb}
							</Button>
						)
					) : (
						<Button
							disabled={busy}
							onClick={() => void reread()}
							data-testid={`${id}-refresh`}
						>
							다시 읽기
						</Button>
					)}
				</>
			}
		>
			{setting && desktop ? (
				<input
					ref={field}
					className="field-input"
					type="password"
					autoComplete="off"
					spellCheck={false}
					placeholder="키를 붙여 넣으세요"
					aria-label={keyLabel(k)}
					data-autofocus
					data-testid={`${id}-input`}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.nativeEvent.isComposing) submit();
						// the dialog leaves Escape to a field, so the field closes it
						if (e.key !== "Escape") return;
						e.preventDefault();
						keys.close();
					}}
				/>
			) : null}
			{desktop ? null : (
				<TerminalCommand
					help={COMMANDS[action].help}
					command={COMMANDS[action].line(cli, k.name)}
					autoFocus={setting}
					data-testid={`${id}-command`}
				/>
			)}
			{keys.error ? (
				<p className="warn setting-error" role="alert">
					{keys.error}
				</p>
			) : null}
			{unchanged && !busy ? (
				<p className="setting-error" role="status">
					아직 바뀌지 않았습니다. 터미널에서 명령을 실행한 뒤 다시 읽으세요.
				</p>
			) : null}
			{setting ? (
				<>
					{k.name === YOUTUBE_KEY && !k.present ? (
						<YoutubeTerms kind="key" data-testid={`${id}-youtube-terms`} />
					) : null}
					<div className="key-about">
						<a
							href={k.url}
							target="_blank"
							rel="noreferrer"
							data-testid={`${id}-issue`}
						>
							키 발급 페이지
						</a>
						<details>
							<summary data-testid={`${id}-more-toggle`}>자세히</summary>
							<dl className="key-more" data-testid={`${id}-more`}>
								<div>
									<dt>키 이름</dt>
									<dd>
										<code>{k.name}</code>
									</dd>
								</div>
								<div>
									<dt>연결 확인</dt>
									<dd>{k.check.note || "확인하지 않습니다"}</dd>
								</div>
								{k.present && k.source === "environment" ? (
									<div>
										<dt>환경 변수</dt>
										<dd>
											앱에서 지울 수 없습니다. 등록하면 키체인 값이 먼저
											쓰입니다
										</dd>
									</div>
								) : null}
							</dl>
						</details>
					</div>
				</>
			) : null}
		</SettingDialog>
	);
}

/** The dialog `keys` has open, if any. A section that shows keys draws it once. */
export function KeyDialog({ keys }: { keys: Keys }) {
	const open = keys.dialog;
	const k = dialogKey(keys);
	return open && k ? (
		<OpenKeyDialog
			key={`${k.name}-${open.action}`}
			k={k}
			action={open.action}
			keys={keys}
		/>
	) : null;
}
