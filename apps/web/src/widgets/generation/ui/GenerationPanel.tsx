import type { VideoDocument } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import type { ProviderDiscovery } from "@fishcut/core/providers";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { DocumentEditor } from "@/features/edit";
import type { Playback } from "@/features/playback";
import type { Selection } from "@/features/select-segment";
import { daemon, type JobRecord, type ModelSummary } from "@/shared/api";
import { errorMessage } from "@/shared/lib/error-message.ts";
import {
	onThisMac,
	openSettings,
	useSettingsSection,
} from "@/shared/lib/settings-nav.ts";
import { useFocusRevision } from "@/shared/lib/use-focus-revision.ts";
import {
	readViewSetting,
	writeViewSetting,
} from "@/shared/lib/view-settings.ts";
import { whileLive } from "@/shared/lib/while-live.ts";
import {
	Button,
	ImageStylePicker,
	KeyMissingList,
	KeyMissingRow,
	LoaderIcon,
	ModelMissingRow,
	Skeleton,
	SkeletonBlock,
	SkeletonLine,
} from "@/shared/ui";
import { Check } from "@/shared/ui/Check.tsx";
import { Select } from "@/shared/ui/Select.tsx";
import { VoicePicker } from "@/shared/ui/VoicePicker.tsx";
import { compatibleVoices } from "@/shared/ui/VoiceSelect.tsx";
import {
	AGENT_IMAGE_KEYS,
	AGENT_IMAGES,
	type AgentImageKey,
	estimatedCostText,
	executableOptions,
	GENERATION,
	type GenerationKind,
	imageStyleParams,
	unavailable,
} from "../lib/generation.ts";
import {
	firstReadyProvider,
	listedProviders,
	probeFailed,
	providerReady,
	serversToProbe,
} from "../lib/readiness.ts";
import { useImageStyles } from "../lib/useImageStyles.ts";
import { useInsert } from "../lib/useInsert.ts";
import { AgentImagePanel } from "./AgentImagePanel.tsx";
import { AudioPreview } from "./AudioPreview.tsx";

/** The person's provider choice for a tool, kept on this device (a view setting, not the document). */
const choiceKey = (kind: GenerationKind) =>
	`fishcut.generation-provider.${kind}`;
/** AI 이미지 and AI 영상 pick the first ready provider when nothing was chosen (#1231); the sound tools start empty. */
const PRESELECT: readonly GenerationKind[] = ["image", "video"];

const running = (job: JobRecord) =>
	job.status === "running" || job.status === "queued";

const withRow = (row: ProviderDiscovery) => (old: ProviderDiscovery[] | null) =>
	(old ?? []).map((p) => (p.id === row.id ? row : p));

/** Generated video playback keeps network waiting visible beside the native controls. */
function GeneratedVideoPreview({ src }: { src: string }) {
	const [state, setState] = useState<
		"loading" | "ready" | "buffering" | "error"
	>("loading");
	return (
		<div
			className="generation-video-preview"
			data-testid="generation-video-preview"
			data-state={state}
			aria-busy={state === "loading" || state === "buffering"}
		>
			{/* biome-ignore lint/a11y/useMediaCaption: Generated video has no caption file yet. */}
			<video
				controls
				playsInline
				src={src}
				onLoadedData={() => setState("ready")}
				onCanPlay={() => setState("ready")}
				onPlaying={() => setState("ready")}
				onWaiting={() => setState("buffering")}
				onStalled={() => setState("buffering")}
				onError={() => setState("error")}
			/>
			{state === "loading" || state === "buffering" ? (
				<span className="generation-video-status" role="status">
					<LoaderIcon spinning inline size={12} />{" "}
					{state === "loading" ? "영상 불러오는 중" : "영상 버퍼링 중"}
				</span>
			) : null}
			{state === "error" ? (
				<span className="generation-video-status warn" role="alert">
					영상을 읽지 못했습니다
				</span>
			) : null}
		</div>
	);
}

/** Generation makes a library asset. Only the explicit insert button changes the timeline. */
export function GenerationPanel({
	kind,
	projectId,
	doc,
	editor,
	playback,
	selection,
}: {
	kind: GenerationKind;
	projectId: string;
	doc: VideoDocument;
	editor: DocumentEditor;
	playback: Playback;
	selection: Selection;
}) {
	const spec = GENERATION[kind];
	const capability = spec.capability;
	const isAudio = spec.assetKind === "audio";
	const [imageMode, setImageMode] = useState<"provider" | AgentImageKey>(
		"provider",
	);
	const agentKey =
		kind === "image" && imageMode !== "provider" ? imageMode : null;
	const agentMode = agentKey !== null;
	const imageStyle = useImageStyles();
	const settingsSection = useSettingsSection();
	const focusRevision = useFocusRevision();
	const [providers, setProviders] = useState<ProviderDiscovery[] | null>(null);
	// only AI 이미지/영상 keep the person's choice; the sound tools start empty as before
	const preselect = PRESELECT.includes(kind);
	const [providerId, setProviderId] = useState(() =>
		preselect ? (readViewSetting(choiceKey(kind)) ?? "") : "",
	);
	// true once the person chose (or the saved choice was read): never replaced by an automatic pick (#1178)
	const chose = useRef(providerId !== "");
	const providerIdRef = useRef(providerId);
	providerIdRef.current = providerId;
	const [probed, setProbed] = useState(false);
	const [modelId, setModelId] = useState("");
	const [catalog, setCatalog] = useState<ModelSummary[]>([]);
	const catalogRef = useRef(catalog);
	catalogRef.current = catalog;
	const [summary, setSummary] = useState<ModelSummary | null>(null);
	const [options, setOptions] = useState<Record<string, Json>>({});
	const [text, setText] = useState("");
	const [name, setName] = useState("");
	const [language, setLanguage] = useState("ko");
	const [voice, setVoice] = useState("");
	const [instruct, setInstruct] = useState("");
	const [folder, setFolder] = useState("");
	const [paid, setPaid] = useState(false);
	const [busy, setBusy] = useState(false);
	const [refreshing, setRefreshing] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [job, setJob] = useState<JobRecord | null>(null);
	const [editing, setEditing] = useState(true);
	const [resultInfo, setResultInfo] = useState<{
		provider: string;
		model: string;
		voice: string;
	} | null>(null);
	const [result, setResult] = useState<string | null>(null);
	const { inserting, insert } = useInsert({ doc, editor, playback, selection });
	const alive = useRef(true);
	const attempt = useRef(0);
	const cancelRequested = useRef(false);
	const activeJob = useRef<string | null>(null);
	// The lists are read when the panel opens, when the window gets the focus back and when the settings dialog closes
	// (a key or a folder may have changed there; the dialog is on the same page, so the panel stays mounted). A local
	// server (ComfyUI) is asked at the same moments: one request to this machine, nothing is polled. Opening asks the
	// daemon's 5 minute cache; the later reads refresh the server-type providers (free, local) so a server started or
	// stopped meanwhile shows without waiting.
	const load = useCallback(
		async (again: boolean) => {
			if (agentMode) return;
			const [p, m] = await Promise.all(
				again
					? [daemon.refreshProviders(), daemon.refreshModels()]
					: [daemon.providers(), daemon.models()],
			);
			if (!alive.current) return;
			// the remote address does not probe this Mac's servers (the daemon refuses it there, #2093)
			const ids = onThisMac(location)
				? serversToProbe(p, capability, again)
				: [];
			const answers = await Promise.all(
				ids.map((id) =>
					(again
						? daemon.refreshProvider(id)
						: daemon.ensureProvider(id)
					).catch((e) => {
						const row = p.find((one) => one.id === id);
						return row ? probeFailed(row, e) : null;
					}),
				),
			);
			if (!alive.current) return;
			setCatalog(m);
			setProviders(
				p.map((row) => answers.find((a) => a?.id === row.id) ?? row),
			);
			setProbed(true);
			// a saved choice of a provider that is gone is no choice
			if (
				chose.current &&
				!p.some(
					(r) =>
						r.id === providerIdRef.current &&
						r.capabilities.includes(capability),
				)
			) {
				chose.current = false;
				writeViewSetting(choiceKey(kind), null);
				setProviderId("");
			}
		},
		[agentMode, kind, capability],
	);
	useEffect(() => {
		alive.current = true;
		void load(false).catch((e) => {
			if (alive.current) setError(errorMessage(e));
		});
		return () => {
			alive.current = false;
			attempt.current++;
		};
	}, [load]);
	const settingsWasOpen = useRef(false);
	const first = useRef(true);
	useLayoutEffect(() => {
		if (agentMode) return;
		const closed = settingsWasOpen.current && !settingsSection;
		settingsWasOpen.current = !!settingsSection;
		const focused = focusRevision > 0;
		if (first.current) {
			first.current = false;
			return;
		}
		if (closed || focused)
			void load(true).catch((e) => {
				if (alive.current) setError(errorMessage(e));
			});
	}, [agentMode, settingsSection, focusRevision, load]);
	useEffect(() => {
		// the remote address keeps the list's row: it does not ask a provider again (#2093)
		if (agentMode || !providerId || settingsSection || !onThisMac(location))
			return;
		void focusRevision;
		void modelId;
		setRefreshing(true);
		setError(null);
		return whileLive(
			daemon.ensureProvider(providerId),
			(row) => {
				setProviders(withRow(row));
				const [only, ...others] = row.models.filter(
					(m) => m.capability === capability,
				);
				if (only && others.length === 0) {
					setModelId(only.id);
					setSummary(catalogRef.current.find((m) => m.id === only.id) ?? null);
				}
				setRefreshing(false);
			},
			(e) => {
				setError(errorMessage(e));
				setRefreshing(false);
			},
		);
	}, [
		agentMode,
		providerId,
		modelId,
		capability,
		settingsSection,
		focusRevision,
	]);

	const listed = listedProviders(providers ?? [], capability, providerId);
	const readyId = providers
		? firstReadyProvider(providers, capability, catalog)
		: "";
	// no choice yet: the first ready provider, picked for the person (not saved as their choice). An automatic pick
	// whose own check then says it is not ready (a key the service refused) moves to the next ready one; a pick the
	// person made is never replaced (#1178).
	const noneReady =
		preselect && providers !== null && probed && !providerId && !readyId;
	const provider = listed.find((p) => p.id === providerId);
	// the cloud providers the list offers that have no key yet: the none-ready state names each (#1735)
	const keyless = listed.filter(
		(p) => p.runs === "api" && p.connection === "key_missing",
	);
	const models =
		provider?.models.filter((m) => m.capability === capability) ?? [];
	const model = models.find((m) => m.id === modelId);
	const reason =
		provider && model
			? unavailable(
					provider,
					model,
					catalog.some(
						(m) => m.provider === provider.id && m.state === "configured",
					),
				)
			: null;
	const voiceValues =
		model?.options.find((o) => o.id === "voice" && o.executable)?.values ??
		summary?.voices ??
		[];
	const voices = compatibleVoices(voiceValues, language);
	const selectedVoice =
		typeof options.voice === "string" ? options.voice : voice;
	const needsVoice = kind === "audio" && summary?.voice_mode !== "design";
	const voiceBlocked =
		needsVoice && !voices.some((v) => v.id === selectedVoice);
	const asset = result ? doc.assets.find((a) => a.id === result) : undefined;
	const pickModel = useCallback((id: string) => {
		setResult(null);
		setJob(null);
		setModelId(id);
		setSummary(catalogRef.current.find((m) => m.id === id) ?? null);
		setOptions({});
		setVoice("");
		setInstruct("");
		setPaid(false);
		setError(null);
	}, []);
	const reset = useCallback(() => {
		pickModel("");
		setFolder("");
	}, [pickModel]);
	const autoPicked = useRef("");
	useEffect(() => {
		if (agentMode) return;
		if (!preselect || !probed || chose.current) return;
		const current = providers?.find((p) => p.id === providerId);
		const stillReady = current && providerReady(current, capability, catalog);
		if (!providerId && readyId) {
			autoPicked.current = readyId;
			setProviderId(readyId);
		} else if (providerId && providerId === autoPicked.current && !stillReady) {
			autoPicked.current = readyId;
			reset();
			setProviderId(readyId);
		}
	}, [
		preselect,
		probed,
		providerId,
		readyId,
		providers,
		catalog,
		capability,
		reset,
		agentMode,
	]);
	if (agentKey) {
		return (
			<AgentImagePanel
				agent={agentKey}
				projectId={projectId}
				doc={doc}
				editor={editor}
				playback={playback}
				selection={selection}
				onSwitchToProvider={() => setImageMode("provider")}
			/>
		);
	}
	const refresh = async (configure = false) => {
		setRefreshing(true);
		setError(null);
		try {
			if (!provider) {
				const [rows, models] = await Promise.all([
					daemon.providers(),
					daemon.models(),
				]);
				if (alive.current) {
					setProviders(rows);
					setCatalog(models);
				}
				return;
			}
			const p =
				configure && model
					? await daemon.configureProvider(provider.id, {
							...provider.config.model_paths,
							[model.id]: folder.trim(),
						})
					: await daemon.refreshProvider(provider.id);
			const models = await daemon.models();
			if (!alive.current) return;
			setCatalog(models);
			setProviders(withRow(p));
		} catch (e) {
			if (alive.current) setError(errorMessage(e));
		} finally {
			if (alive.current) setRefreshing(false);
		}
	};
	const generate = async () => {
		if (
			!provider ||
			!model ||
			reason ||
			busy ||
			!text.trim() ||
			voiceBlocked ||
			(provider.runs === "api" && !paid)
		)
			return;
		const mine = ++attempt.current;
		const current = () => alive.current && attempt.current === mine;
		cancelRequested.current = false;
		activeJob.current = null;
		setPaid(false);
		setBusy(true);
		setError(null);
		setResult(null);
		setJob(null);
		try {
			const selected = await daemon.selectProviderModel(
				provider.id,
				model.id,
				executableOptions(model, options),
			);
			if (!current() || cancelRequested.current) return;
			setSummary(selected);
			const params: Record<string, Json> = {
				model: selected.id,
				name: name.trim() || spec.defaultName,
				...(provider.runs === "api" && kind !== "image"
					? { confirm_paid: true }
					: {}),
			};
			if (kind === "audio") {
				params.text = text.trim();
				params.language = language;
				if (selectedVoice) params.voice = selectedVoice;
				if (selected.voice_mode) params.voice_mode = selected.voice_mode;
				if (model.supports_instruct === true && instruct.trim())
					params.instruct = instruct.trim();
			} else {
				params.prompt = text.trim();
				if (kind === "image")
					Object.assign(params, imageStyleParams(imageStyle.styleId));
			}
			let next = await daemon.startJob(projectId, spec.job, params);
			activeJob.current = next.id;
			if (cancelRequested.current || !current())
				next = await daemon.cancelJob(next.id);
			while (current()) {
				setJob(next);
				if (!running(next)) break;
				next = await daemon.job(next.id, 1);
			}
			if (!current()) return;
			if (next.status === "failed") throw new Error(next.error ?? "생성 실패");
			if (next.status === "done" && !cancelRequested.current) {
				const id = next.result?.asset_id;
				if (typeof id !== "string")
					throw new Error("생성 결과의 에셋을 찾을 수 없습니다");
				setEditing(false);
				setResultInfo({
					provider: provider.label,
					model: model.label,
					voice: voices.find((v) => v.id === selectedVoice)?.label ?? "",
				});
				setResult(id);
			}
		} catch (e) {
			if (current()) setError(errorMessage(e));
		} finally {
			if (current()) {
				setBusy(false);
				activeJob.current = null;
			}
		}
	};
	const cancel = async () => {
		cancelRequested.current = true;
		if (!activeJob.current) return;
		try {
			const canceled = await daemon.cancelJob(activeJob.current);
			if (alive.current) setJob(canceled);
		} catch (e) {
			if (alive.current) setError(errorMessage(e));
		}
	};
	const setOption = (id: string, value: Json | undefined) =>
		setOptions(({ [id]: _, ...others }) =>
			value === undefined ? others : { ...others, [id]: value },
		);
	const canGenerate =
		!busy &&
		!refreshing &&
		!!model &&
		!reason &&
		!voiceBlocked &&
		!!text.trim() &&
		(provider?.runs !== "api" || paid);
	return (
		<section
			className="generation-panel"
			data-testid={`generation-${kind}`}
			aria-label={spec.label}
		>
			<div className="generation-heading">
				<b>{spec.label}</b>
				<div className="generation-heading-actions">
					{kind === "image"
						? AGENT_IMAGE_KEYS.map((key) => (
								<button
									key={key}
									type="button"
									className="chrome-button"
									onClick={() => setImageMode(key)}
									data-testid={`generation-image-${key}-mode`}
								>
									{AGENT_IMAGES[key].label}
								</button>
							))
						: null}
					<button
						type="button"
						className="chrome-button"
						disabled={busy || refreshing}
						onClick={() => void refresh()}
						title="모델과 목소리 새로고침"
					>
						새로고침
					</button>
				</div>
			</div>
			<div className="generation-scroll">
				{providers === null && !error ? (
					<Skeleton label="공급자 불러오는 중">
						<SkeletonLine width="20%" />
						<SkeletonBlock height={28} />
						<SkeletonLine width="20%" />
						<SkeletonBlock height={28} />
					</Skeleton>
				) : null}
				{noneReady ? (
					<div
						className="generation-status"
						data-testid={`generation-${kind}-none-ready`}
					>
						<p role="status">준비된 공급자가 없습니다</p>
						{keyless.length > 0 ? (
							<KeyMissingList>
								{keyless.map((p) => (
									<KeyMissingRow
										key={p.id}
										name={p.label}
										keyName={p.key_name}
										testId={`generation-${kind}-key-missing-${p.id}`}
									/>
								))}
							</KeyMissingList>
						) : null}
						<Button
							data-testid={`generation-${kind}-open-settings`}
							onClick={() => openSettings("providers")}
						>
							모델과 연결
						</Button>
					</div>
				) : null}
				<fieldset
					hidden={noneReady}
					disabled={busy || refreshing}
					className="generation-fields"
					onChange={(e) => {
						if (!(e.target as HTMLElement).hasAttribute("data-paid-confirm"))
							setPaid(false);
					}}
				>
					{/* until the list is here its two pickers have nothing to offer: the skeleton above stands in their place */}
					<div
						className="generation-source"
						hidden={providers === null && !error}
					>
						<Select
							labelClass="step-field"
							label={<span>공급자</span>}
							data-testid={`generation-${kind}-provider`}
							value={providerId}
							onPick={(id) => {
								chose.current = true;
								if (preselect) writeViewSetting(choiceKey(kind), id || null);
								setProviderId(id);
								reset();
							}}
						>
							<option value="">공급자 선택</option>
							{(["api", "local"] as const).map((runs) => (
								<optgroup
									key={runs}
									label={runs === "api" ? "클라우드" : "이 기기"}
								>
									{listed
										.filter((p) => p.runs === runs)
										.map((p) => (
											<option key={p.id} value={p.id}>
												{p.label}
											</option>
										))}
								</optgroup>
							))}
						</Select>
						{provider ? (
							<Select
								labelClass="step-field"
								label={<span>모델</span>}
								data-testid={`generation-${kind}-model`}
								value={modelId}
								onPick={(id) => {
									const chosen = models.find((m) => m.id === id);
									if (
										chosen?.languages.length &&
										!chosen.languages.includes(language)
									)
										setLanguage(chosen.languages[0] ?? "ko");
									pickModel(id);
								}}
							>
								<option value="">모델 선택</option>
								{models.map((m) => (
									<option key={m.id} value={m.id}>
										{m.label}
										{!m.supported
											? " (지원 안 함)"
											: m.availability === "missing"
												? " (설치 필요)"
												: ""}
									</option>
								))}
							</Select>
						) : null}
					</div>
					{refreshing ? (
						<p className="dim" role="status">
							<LoaderIcon spinning inline size={12} /> 모델과 목소리 불러오는 중
						</p>
					) : provider ? (
						<div className="generation-status" role="status">
							{provider.runs === "api" ? "클라우드 · 유료" : "이 기기"}
							{provider.connection === "key_missing"
								? ""
								: provider.error
									? " · 연결 확인 필요"
									: provider.connection === "connected"
										? " · 연결됨"
										: ""}
							{provider.stale ? " · 이전 목록" : ""}
						</div>
					) : null}
					{/* a missing key is the 키 없음 줄's to say: the service's answer for it names the key */}
					{provider?.error && provider.connection !== "key_missing" ? (
						<p className="warn">{errorMessage(provider.error)}</p>
					) : null}
					{provider?.connection === "key_missing" ? (
						<KeyMissingRow
							name={provider.label}
							keyName={provider.key_name}
							testId={`generation-${kind}-key-missing`}
						/>
					) : null}
					{provider && models.length === 0 ? (
						<p className="dim">사용 가능한 모델 없음</p>
					) : null}
					{model && provider?.connection !== "key_missing" ? (
						<div className="generation-inputs" hidden={!!asset && !editing}>
							{provider?.runs === "local" &&
							model.downloadable &&
							model.availability === "missing" ? (
								<ModelMissingRow
									model={{ ...model, provider: provider.id }}
									onComplete={() => void load(true)}
								/>
							) : reason ? (
								<p className="warn" role="status">
									{reason}
								</p>
							) : null}
							<label className="step-field generation-text">
								<span>
									{spec.promptLabel}
									<span className="dim">{text.length}자</span>
								</span>
								<textarea
									data-testid={`generation-${kind}-prompt`}
									rows={5}
									value={text}
									placeholder={
										kind === "audio"
											? "목소리로 만들 글을 입력하세요"
											: kind === "music"
												? "분위기와 악기, 템포를 설명하세요"
												: kind === "sfx"
													? "어떤 소리인지 설명하세요"
													: "만들고 싶은 모습을 입력하세요"
									}
									onChange={(e) => setText(e.target.value)}
								/>
							</label>
							{kind === "image" ? (
								<div className="step-field">
									<span>그림체</span>
									<ImageStylePicker
										styles={imageStyle.styles}
										value={imageStyle.styleId}
										onChange={imageStyle.setStyleId}
										disabled={busy}
										testId="generation-image-style"
									/>
								</div>
							) : null}
							{kind === "audio" && needsVoice ? (
								<div className="step-field">
									<span>목소리</span>
									<VoicePicker
										disabled={busy || refreshing}
										voices={voiceValues}
										language={language}
										value={selectedVoice}
										onChange={(value) => {
											setVoice(value);
											setOption("voice", value);
											setPaid(false);
										}}
										testId={`generation-${kind}-voice`}
										{...(provider ? { previewProvider: provider.id } : {})}
									/>
								</div>
							) : null}
							<details className="generation-more">
								<summary>추가 설정</summary>
								<div className="generation-fields">
									<label className="step-field">
										<span>이름</span>
										<input
											className="insp-input"
											value={name}
											maxLength={100}
											placeholder="자동 이름"
											onChange={(e) => setName(e.target.value)}
										/>
									</label>
									{kind === "audio" ? (
										<Select
											labelClass="step-field"
											label={<span>언어</span>}
											aria-label="언어"
											value={language}
											onPick={setLanguage}
											options={(model.languages.length
												? model.languages
												: ["ko", "en"]
											).map((l) => [
												l,
												l === "ko" ? "한국어" : l === "en" ? "영어" : l,
											])}
										/>
									) : null}
									{kind === "audio" && model.supports_instruct === true ? (
										<label className="step-field">
											<span>말투</span>
											<input
												className="insp-input"
												value={instruct}
												onChange={(e) => setInstruct(e.target.value)}
											/>
										</label>
									) : null}
									{model.options
										.filter((o) => o.id !== "voice")
										.map((option) => (
											<label
												className="step-field"
												key={option.id}
												htmlFor={`generation-${kind}-${option.id}`}
											>
												<span>
													{(
														{
															quality: "품질",
															aspect_ratio: "화면 비율",
															resolution: "해상도",
															duration: "길이",
															output_format: "파일 종류",
														} as Record<string, string>
													)[option.id] ?? option.label}
												</span>
												{option.type === "enum" ? (
													<Select
														id={`generation-${kind}-${option.id}`}
														aria-label={option.label}
														disabled={!option.executable}
														value={String(options[option.id] ?? "")}
														onPick={(id) =>
															setOption(option.id, id || undefined)
														}
														options={[
															["", "모델 기본값"],
															...(option.values ?? []).map(
																(v) => [v.id, v.label] as const,
															),
														]}
													/>
												) : option.type === "boolean" ? (
													<input
														type="checkbox"
														id={`generation-${kind}-${option.id}`}
														checked={options[option.id] === true}
														disabled={!option.executable}
														onChange={(e) =>
															setOption(option.id, e.target.checked)
														}
													/>
												) : (
													<input
														type="number"
														step="any"
														id={`generation-${kind}-${option.id}`}
														className="insp-input"
														min={option.min}
														max={option.max}
														disabled={!option.executable}
														value={
															typeof options[option.id] === "number"
																? Number(options[option.id])
																: ""
														}
														onChange={(e) =>
															setOption(
																option.id,
																e.target.value === ""
																	? undefined
																	: Number(e.target.value),
															)
														}
													/>
												)}
											</label>
										))}
									{provider?.runs === "local" && model.folder_configurable ? (
										<div className="step-field">
											<label htmlFor={`generation-${kind}-folder`}>
												{provider.id === "comfyui"
													? "워크플로 폴더"
													: "모델 폴더"}
											</label>
											<input
												className="insp-input"
												id={`generation-${kind}-folder`}
												value={folder}
												onChange={(e) => setFolder(e.target.value)}
												placeholder="이 기기의 폴더 경로"
											/>
											<Button
												disabled={!folder.trim()}
												onClick={() => void refresh(true)}
											>
												폴더 연결
											</Button>
											{model.description ? (
												<p className="dim">{model.description}</p>
											) : null}
										</div>
									) : null}
								</div>
							</details>
						</div>
					) : null}
				</fieldset>
				{asset ? (
					<button
						type="button"
						className="generation-edit-input"
						onClick={() => setEditing((v) => !v)}
						aria-expanded={editing}
					>
						<span>{text.length > 34 ? `${text.slice(0, 34)}…` : text}</span>
						<b>{editing ? "접기" : "입력 수정"}</b>
					</button>
				) : null}
				{job && job.status !== "done" ? (
					<div
						className="generation-job"
						role="status"
						data-testid={`generation-${kind}-status`}
					>
						{running(job) ? <progress max={1} value={job.progress} /> : null}
						<span>
							{job.status === "canceled"
								? "취소됨"
								: job.status === "failed"
									? "실패"
									: (job.message ?? "생성 중")}
						</span>
					</div>
				) : null}
				{error ? (
					<p
						className="warn"
						role="alert"
						data-testid={`generation-${kind}-error`}
					>
						{error}
					</p>
				) : null}
				{asset ? (
					<div
						className="generation-result"
						data-testid={`generation-${kind}-result`}
					>
						<div className="generation-result-title">
							<b>
								{asset.name?.startsWith("Generated ")
									? spec.defaultName
									: (asset.name ?? spec.label)}
							</b>
							<span className="dim">보관함에 저장됨</span>
						</div>
						<span className="generation-result-source dim">
							{[resultInfo?.provider, resultInfo?.voice || resultInfo?.model]
								.filter(Boolean)
								.join(" · ")}
						</span>
						{kind === "image" ? (
							<img
								src={daemon.mediaUrl(projectId, asset.id)}
								alt={asset.name ?? "생성 이미지"}
							/>
						) : isAudio ? (
							<AudioPreview
								key={asset.id}
								src={daemon.mediaUrl(projectId, asset.id)}
								onPlay={() => playback.pause()}
								durationUs={
									typeof asset.props.duration_us === "number"
										? asset.props.duration_us
										: undefined
								}
							/>
						) : (
							<GeneratedVideoPreview
								src={daemon.mediaUrl(projectId, asset.id)}
							/>
						)}
					</div>
				) : null}
			</div>
			<div className="generation-footer" hidden={noneReady}>
				{asset ? (
					<Button
						variant="primary"
						className="generation-insert"
						disabled={inserting || busy}
						onClick={() => void insert(asset.id, "생성 결과 넣기")}
						data-testid={`generation-${kind}-insert`}
					>
						타임라인에 추가
					</Button>
				) : null}
				<div
					className={
						asset ? "generation-regeneration" : "generation-before-actions"
					}
				>
					{provider?.runs === "api" &&
					model &&
					provider.connection !== "key_missing" ? (
						<Check
							className="generation-paid"
							checked={paid}
							data-paid-confirm="true"
							onCheck={setPaid}
						>
							{asset ? "다시 생성 1회 비용 확인" : "유료 생성 1회 확인"}
							<span
								className="generation-paid-estimate"
								data-testid={`generation-${kind}-estimate`}
							>
								{estimatedCostText(kind, model, text, language, options)}
							</span>
						</Check>
					) : null}
					<div className="generation-actions">
						<Button
							variant={asset ? "default" : "primary"}
							data-testid={`generation-${kind}-start`}
							icon={busy ? <LoaderIcon spinning /> : undefined}
							disabled={!canGenerate}
							onClick={() => void generate()}
						>
							{busy ? "생성 중" : asset ? "다시 생성" : "생성"}
						</Button>
						{busy ? (
							<Button
								onClick={() => void cancel()}
								data-testid={`generation-${kind}-cancel`}
							>
								취소
							</Button>
						) : null}
					</div>
				</div>
			</div>
		</section>
	);
}
