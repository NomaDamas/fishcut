import { documentDuration } from "@fishcut/core/document";
import { isFrameRateRenderable } from "@fishcut/core/planner";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
	ProjectMirror,
	segmentLabel,
	timelineTracks,
	trackLabel,
} from "@/entities/project";
import {
	DocumentEditor,
	deleteSegment,
	deleteSideCommand,
	splitAt,
} from "@/features/edit";
import { Playback, PreviewFullscreen } from "@/features/playback";
import { Selection } from "@/features/select-segment";
import { daemon } from "@/shared/api";
import { errorMessage, useStore } from "@/shared/lib";
import { SkeletonScreen } from "@/shared/ui";
import { MobileEditBar } from "@/widgets/mobile-edit";
import { Preview } from "@/widgets/preview";
import { Transport } from "@/widgets/transport";
import styles from "./Phone.module.css";

function subscribe(change: () => void) {
	window.addEventListener("hashchange", change);
	return () => window.removeEventListener("hashchange", change);
}

export function parsePhoneRoute(hash: string) {
	const pair = /^#\/pair\/([^/]+)\/([a-f0-9]{64})$/.exec(hash);
	const project = /^#\/p\/([^/]+)$/.exec(hash);
	const encodedId = pair?.[1] ?? project?.[1];
	if (!encodedId) return null;
	try {
		const projectId = decodeURIComponent(encodedId);
		if (!projectId.trim() || [".", ".."].includes(projectId)) return null;
		return { projectId, ticket: pair?.[2] };
	} catch {
		return null;
	}
}

export function PhonePage() {
	const hash = useSyncExternalStore(subscribe, () => location.hash);
	const route = parsePhoneRoute(hash);
	if (route?.ticket) {
		const { projectId, ticket } = route;
		return (
			<ConnectPhone
				key={hash}
				onConnect={async (name) => {
					const { project_id } = await daemon.redeemPhone(
						projectId,
						ticket,
						name,
					);
					location.replace(`/phone/#/p/${encodeURIComponent(project_id)}`);
				}}
			/>
		);
	}
	if (route)
		return <PhoneEditor key={route.projectId} projectId={route.projectId} />;
	return (
		<p className={styles.message}>
			연결 주소가 올바르지 않습니다. Mac에서 이 프로젝트의 QR 코드를 다시
			스캔하세요.
		</p>
	);
}

export function ConnectPhone({
	onConnect,
}: {
	onConnect: (name: string) => Promise<void>;
}) {
	const [name, setName] = useState("내 휴대폰");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	async function connect() {
		setBusy(true);
		setError("");
		try {
			await onConnect(name.trim());
		} catch (e) {
			setError(errorMessage(e));
			setBusy(false);
		}
	}
	return (
		<main className={styles.dialog}>
			<h1>휴대폰에서 열기</h1>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					if (!busy) void connect();
				}}
			>
				<label>
					휴대폰 이름{" "}
					<input
						value={name}
						maxLength={64}
						onChange={(e) => setName(e.target.value)}
						required
					/>
				</label>
				<button disabled={busy || !name.trim()} type="submit">
					이 휴대폰 연결
				</button>
			</form>
			{error && (
				<p role="alert">{error} Mac에서 새 QR 코드를 발급해 다시 스캔하세요.</p>
			)}
		</main>
	);
}

function PhoneEditor({ projectId }: { projectId: string }) {
	const mirror = useMemo(() => new ProjectMirror(projectId), [projectId]);
	const editor = useMemo(() => new DocumentEditor(projectId), [projectId]);
	const playback = useMemo(() => new Playback(), []);
	const fullscreen = useMemo(() => new PreviewFullscreen(), []);
	const selection = useMemo(() => new Selection(), []);
	const selected = useStore(selection.store);
	const edit = useStore(editor.store);
	const view = useStore(mirror.store);
	const doc = view.doc;
	useEffect(() => {
		mirror.start();
		void mirror.refresh();
		return () => mirror.stop();
	}, [mirror]);
	useEffect(() => () => playback.dispose(), [playback]);
	useEffect(() => {
		if (doc) playback.setDuration(documentDuration(doc));
	}, [doc, playback]);
	useEffect(() => {
		const current = selection.current;
		if (
			doc &&
			current &&
			!doc.tracks.some((t) => t.segments.some((s) => s.id === current))
		)
			selection.select(null);
	}, [doc, selection]);
	if (view.error)
		return (
			<p className={styles.message} role="status">
				{`${view.error} Mac에서 연결 상태를 확인하거나 새 QR 코드를 스캔하세요.`}
			</p>
		);
	if (!doc) return <SkeletonScreen label="프로젝트를 여는 중…" />;
	if (!isFrameRateRenderable(doc.canvas.fps))
		return (
			<p className={styles.message}>
				이 프로젝트의 프레임 속도를 미리볼 수 없습니다.
			</p>
		);
	return (
		<main className={styles.editor}>
			<h1>{view.summary?.name}</h1>
			<Preview
				pairedPhone
				projectId={projectId}
				documentRevision={
					view.summary?.revision === undefined
						? undefined
						: String(view.summary.revision)
				}
				doc={doc}
				table={view.table}
				fonts={view.fonts}
				playback={playback}
				selection={selection}
				editor={editor}
				fullscreen={fullscreen}
			/>
			<Transport
				playback={playback}
				fps={doc.canvas.fps}
				fullscreen={fullscreen}
			/>
			<Seek playback={playback} />
			<MobileEditBar
				alwaysVisible
				doc={doc}
				selection={selection}
				playback={playback}
				onSplit={() => {
					const commands = splitAt(doc, playback.state.time_us, selected);
					const right =
						selected && commands.length === 1 && commands[0]?.params.new_id;
					void editor.apply(commands, "조각 나누기").then((ok) => {
						if (ok && typeof right === "string") selection.select(right);
					});
				}}
				onTrim={(side) => {
					const command = deleteSideCommand(
						doc,
						selected,
						side,
						playback.state.time_us,
					);
					if (command)
						void editor.apply(
							command,
							side === "left" ? "왼쪽 지우기" : "오른쪽 지우기",
						);
				}}
				onDelete={() => {
					if (selected)
						void editor.apply(deleteSegment(selected), "조각 지우기");
				}}
			/>
			{edit.error && <p role="alert">{edit.error}</p>}
			<section className={styles.tracks} aria-label="타임라인">
				{timelineTracks(doc).map((track) => (
					<div key={track.id}>
						<h2>{trackLabel(doc, track)}</h2>
						{track.segments.map((segment) => (
							<button
								key={segment.id}
								type="button"
								disabled={track.locked}
								aria-pressed={selected === segment.id}
								onClick={() => {
									selection.select(segment.id);
									playback.seek(segment.at_us);
								}}
							>
								{segmentLabel(doc, segment)}
							</button>
						))}
					</div>
				))}
			</section>
		</main>
	);
}

function Seek({ playback }: { playback: Playback }) {
	const state = useStore(playback.store);
	return (
		<input
			className={styles.seek}
			aria-label="재생 위치"
			type="range"
			min="0"
			max={state.duration_us}
			step="1"
			value={state.time_us}
			onChange={(e) => playback.seek(e.target.valueAsNumber)}
		/>
	);
}
