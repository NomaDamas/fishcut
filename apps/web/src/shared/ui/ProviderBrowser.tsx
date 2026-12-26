// Shared discovery view. Expanding a provider hydrates its cached metadata through the daemon TTL gate.

import type {
	DiscoveredModel,
	ProviderDiscovery,
	ProviderOption,
	SelectedOptions,
} from "@fishcut/core/providers";
import { Fragment, useEffect, useId, useRef, useState } from "react";
import { daemon, type ModelSummary } from "@/shared/api";
import { canPickFolder, pickFolder } from "@/shared/lib/desktop.ts";
import { errorMessage } from "@/shared/lib/error-message.ts";
import { openSettings } from "@/shared/lib/settings-nav.ts";
import { whileLive } from "@/shared/lib/while-live.ts";
import { Button } from "./Button.tsx";
import { ChevronDownIcon, LoaderIcon, NextIcon } from "./icons.tsx";
import { ModelDownloadButton } from "./ModelDownloadButton.tsx";
import { Select } from "./Select.tsx";
import { Skeleton, SkeletonBlock, SkeletonRows } from "./Skeleton.tsx";

const CONNECTION = {
	unchecked: "아직 확인 안 함",
	connected: "연결됨",
	unreachable: "연결할 수 없음",
	rejected: "인증 거절",
	key_missing: "키 없음",
	unsupported: "목록 확인 지원 안 함",
};
const SOURCE = {
	live: "서비스 목록",
	cache: "저장한 목록",
	catalog: "기본 목록",
	local: "로컬 확인",
};
const AVAILABILITY = {
	installed: "모델 파일 확인됨",
	missing: "모델 파일 필요",
	unknown: "준비 상태 미확인",
};
export function providerStatus(p: ProviderDiscovery): string {
	if (p.error) return "다시 확인 필요";
	if (p.stale) return "이전 목록";
	if (p.runs === "api") return CONNECTION[p.connection];
	if (p.tools === "missing") return "설치 필요";
	if (p.models.some((m) => m.availability === "missing"))
		return "모델 파일 필요";
	if (
		p.tools === "available" &&
		p.models.length > 0 &&
		p.models.every((m) => m.availability === "installed")
	)
		return "준비 상태 확인됨";
	if (p.tools === "available" && p.checked_at) return "도구 확인됨";
	return "확인 필요";
}

const GROUPS = [
	{ runs: "local", label: "이 기기" },
	{ runs: "api", label: "API 서비스" },
] as const;

/** The states a folded group counts, because the person can do something about them. */
const TO_DO: readonly string[] = [
	"설치 필요",
	"모델 파일 필요",
	CONNECTION.key_missing,
	CONNECTION.rejected,
	CONNECTION.unreachable,
	"다시 확인 필요",
];

/** What a folded group says of its providers: how many, and how many wait for the person. */
export function groupSummary(providers: readonly ProviderDiscovery[]): string {
	const states = providers.map(providerStatus);
	return [
		`공급자 ${providers.length}개`,
		...TO_DO.flatMap((state) => {
			const n = states.filter((s) => s === state).length;
			return n ? [`${state} ${n}개`] : [];
		}),
	].join(", ");
}

const CAPABILITY_LABELS: Record<string, string> = {
	text_to_speech: "음성 만들기",
	music_generation: "음악 만들기",
	sound_effect_generation: "효과음 만들기",
	alignment: "단어 시각 맞추기",
	image_generation: "이미지 만들기",
	visual_stage3d: "3D 무대",
	visual_composition: "컴포지션",
	visual_manim: "Manim 도식",
	reference_analysis: "레퍼런스 분석",
	reference_separation: "소리 분리",
	reference_download: "영상 가져오기",
	music_recognition: "곡 찾기",
};
const capabilityLabel = (id: string) => CAPABILITY_LABELS[id] ?? id;

export function matchingModels(
	providers: readonly ProviderDiscovery[],
	capability: string | undefined,
	query: string,
) {
	const q = query.trim().toLocaleLowerCase();
	return providers
		.map((p) => ({
			...p,
			models: p.models.filter(
				(m) =>
					(!capability || m.capability === capability) &&
					(!q ||
						`${p.label} ${m.label} ${m.provider_model_id} ${m.capability} ${m.languages.join(" ")} ${m.options.flatMap((o) => o.values?.flatMap((v) => [v.label, ...(v.languages ?? [])]) ?? []).join(" ")}`
							.toLocaleLowerCase()
							.includes(q)),
			),
		}))
		.filter((p) => (!capability && !q) || p.models.length > 0);
}
export function executionOptions(options: SelectedOptions): SelectedOptions {
	return Object.fromEntries(
		Object.entries(options).filter(([id]) => id !== "voice"),
	);
}

function OptionField({
	option,
	value,
	onChange,
}: {
	option: ProviderOption;
	value: unknown;
	onChange(value: string | number | boolean | undefined): void;
}) {
	const id = useId();
	const [search, setSearch] = useState("");
	const values = (option.values ?? []).filter(
		(v) =>
			v.id === value ||
			`${v.label} ${(v.languages ?? []).join(" ")}`
				.toLocaleLowerCase()
				.includes(search.toLocaleLowerCase()),
	);
	const select = (
		picked: string,
		list: readonly (readonly [string, string])[],
		pick: (picked: string) => string | boolean,
	) => (
		<Select
			id={id}
			aria-label={option.label}
			disabled={!option.executable}
			value={picked}
			onPick={(next) => onChange(next === "" ? undefined : pick(next))}
			options={[["", "기본"], ...list]}
		/>
	);
	return (
		<label className="provider-option" htmlFor={id}>
			<span>
				{option.label}
				{!option.executable ? " (실행 지원 안 함)" : ""}
			</span>
			{option.type === "enum" ? (
				<>
					{(option.values?.length ?? 0) > 20 ? (
						<input
							aria-label={`${option.label} 검색`}
							placeholder="이름 또는 언어로 검색 (ko, en)"
							value={search}
							onChange={(e) => setSearch(e.target.value)}
						/>
					) : null}
					{select(
						typeof value === "string" ? value : "",
						values.map((v) => [v.id, v.label]),
						(id) => id,
					)}
				</>
			) : option.type === "boolean" ? (
				select(
					value === undefined ? "" : String(value),
					[
						["true", "켜기"],
						["false", "끄기"],
					],
					(on) => on === "true",
				)
			) : (
				<input
					id={id}
					type="number"
					disabled={!option.executable}
					min={option.min}
					max={option.max}
					value={typeof value === "number" ? value : ""}
					placeholder="기본"
					onChange={(e) =>
						onChange(e.target.value === "" ? undefined : Number(e.target.value))
					}
				/>
			)}
		</label>
	);
}

export function ProviderBrowser({
	capability,
	configure = false,
	onSelect,
}: {
	capability?: string;
	configure?: boolean;
	onSelect?(model: ModelSummary, voice?: string): void;
}) {
	const [providers, setProviders] = useState<ProviderDiscovery[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [filter, setFilter] = useState("");
	const [expanded, setExpanded] = useState<string[]>([]);
	/** In the settings the providers of a group are folded away until its line is pressed or something is searched. */
	const [unfolded, setUnfolded] = useState<string[]>([]);
	const searching = !!query.trim() || !!filter;
	const [scanning, setScanning] = useState(false);
	const scanningRef = useRef(false);
	const [chosen, setChosen] = useState<{
		provider: string;
		model: DiscoveredModel;
	} | null>(null);
	const [options, setOptions] = useState<
		Record<string, string | number | boolean>
	>({});
	const [paths, setPaths] = useState<Record<string, string>>({});
	const [selected, setSelected] = useState("");
	const selectionRef = useRef<HTMLElement>(null);
	const chosenRef = useRef(chosen);
	chosenRef.current = chosen;
	const busyRef = useRef(false);
	useEffect(() => {
		if (chosen) selectionRef.current?.scrollIntoView({ block: "nearest" });
	}, [chosen]);
	useEffect(
		() =>
			whileLive(daemon.providers(), setProviders, (e) =>
				setError(errorMessage(e)),
			),
		[],
	);
	/** One request at a time; a press during it does nothing. A failure is said above the list. */
	const alone = async <T,>(id: string, request: () => Promise<T>) => {
		if (busyRef.current) return;
		busyRef.current = true;
		setBusy(id);
		try {
			return await request();
		} catch (e) {
			setError(errorMessage(e));
		} finally {
			setBusy(null);
			busyRef.current = false;
		}
	};
	const update = (id: string, operation: () => Promise<ProviderDiscovery>) =>
		alone(id, async () => {
			setError(null);
			const row = await operation();
			const current = chosenRef.current;
			if (current?.provider === id) {
				const fresh = row.models.find((m) => m.id === current.model.id);
				setChosen((latest) =>
					latest?.provider === id && latest.model.id === current.model.id
						? fresh
							? { provider: id, model: fresh }
							: null
						: latest,
				);
				if (
					fresh &&
					JSON.stringify(fresh.options) !==
						JSON.stringify(current.model.options)
				)
					setOptions({});
			}
			setProviders((old) => (old ?? []).map((p) => (p.id === id ? row : p)));
		});
	const chooseFolder = async (p: ProviderDiscovery, m: DiscoveredModel) => {
		const path = await alone(p.id, () => pickFolder("model"));
		if (typeof path !== "string") return;
		setPaths((old) => ({ ...old, [`${p.id}:${m.id}`]: path }));
		await update(p.id, () =>
			daemon.configureProvider(p.id, {
				...p.config.model_paths,
				[m.id]: path,
			}),
		);
	};

	const scanLocal = async () => {
		if (scanningRef.current || busyRef.current) return;
		scanningRef.current = true;
		setScanning(true);
		try {
			for (const p of providers ?? []) {
				if (p.runs === "local")
					await update(p.id, () => daemon.refreshProvider(p.id));
			}
		} finally {
			scanningRef.current = false;
			setScanning(false);
		}
	};

	const choose = ({ provider, model }: NonNullable<typeof chosen>) =>
		alone(provider, async () => {
			setError(null);
			const m = await daemon.selectProviderModel(
				provider,
				model.id,
				executionOptions(options),
			);
			if (
				chosenRef.current?.provider !== provider ||
				chosenRef.current.model.id !== model.id
			)
				return;
			setSelected(m.id);
			onSelect?.(
				m,
				typeof options.voice === "string" ? options.voice : undefined,
			);
		});
	const visible = matchingModels(
		providers ?? [],
		capability || filter || undefined,
		query,
	);
	const providerRow = (p: ProviderDiscovery) => {
		const open = expanded.includes(p.id) || !!query.trim();
		return (
			<section
				className="provider-card"
				key={p.id}
				data-testid={`provider-${p.id}`}
			>
				<button
					type="button"
					className="provider-open"
					aria-expanded={open}
					onClick={() => {
						if (!expanded.includes(p.id))
							void update(p.id, () => daemon.ensureProvider(p.id));
						setExpanded((old) =>
							old.includes(p.id)
								? old.filter((id) => id !== p.id)
								: [...old, p.id],
						);
					}}
				>
					<strong>{p.label}</strong>
					<span>
						{providerStatus(p)}, 모델 {p.models.length}개
					</span>
					<span className="provider-chevron" aria-hidden="true">
						{open ? <ChevronDownIcon size={14} /> : <NextIcon size={14} />}
					</span>
				</button>
				<div hidden={!open} className="provider-expanded">
					<div className="provider-about">
						{p.description ? <p className="dim">{p.description}</p> : null}
						{p.connection === "key_missing" ? (
							<Button onClick={() => openSettings("keys", p.key_name)}>
								API 키 연결
							</Button>
						) : null}
						<Button
							disabled={busy !== null}
							icon={busy === p.id ? <LoaderIcon spinning /> : undefined}
							onClick={() =>
								void update(p.id, () => daemon.refreshProvider(p.id))
							}
						>
							{busy === p.id ? "확인 중..." : "목록 새로고침"}
						</Button>
					</div>
					<details className="provider-metadata">
						<summary>목록 정보</summary>
						<p className="dim">
							{CONNECTION[p.connection]} / {SOURCE[p.source]}
							{p.stale ? " / 오래된 목록" : ""} /{" "}
							{p.checked_at
								? new Date(p.checked_at).toLocaleString()
								: "확인 기록 없음"}
							{p.runs === "local"
								? ` / 도구 ${p.tools === "available" ? "있음" : p.tools === "missing" ? "없음" : "상태 모름"}`
								: ""}
						</p>
					</details>
					{!p.complete ? (
						<p className="dim">
							목록 일부만 확인했습니다. 나머지는 아직 표시되지 않습니다.
						</p>
					) : null}
					{p.error ? (
						<p className="warn" role="status">
							{/* looking again does not help while the keychain gives no answer (#2900) */}
							{p.error.code === "keychain_unavailable"
								? errorMessage(p.error)
								: "목록을 확인하지 못했습니다. 이전 목록으로 계속하거나 다시 확인하세요."}
						</p>
					) : null}
					{p.models.length === 0 ? (
						<p className="dim">
							확인된 모델이 없습니다. 목록 새로고침으로 다시 확인하세요.
						</p>
					) : null}
					{p.models.map((m) => (
						<div className="provider-model" key={m.id}>
							<button
								type="button"
								className="provider-model-choice"
								aria-pressed={
									chosen?.provider === p.id && chosen.model.id === m.id
								}
								onClick={() => {
									setChosen({ provider: p.id, model: m });
									setOptions({});
									setSelected("");
								}}
							>
								<strong>{m.label}</strong>
								<span>
									{capabilityLabel(m.capability)},{" "}
									{m.supported
										? p.runs === "local"
											? AVAILABILITY[m.availability]
											: "Fishcut 지원"
										: "아직 지원하지 않는 모델"}
								</span>
								{m.reason ? <span>{m.reason}</span> : null}
							</button>
							{configure && p.runs === "local" && m.folder_configurable ? (
								<details className="provider-metadata">
									<summary>모델 폴더 설정</summary>
									<label className="provider-path">
										모델 폴더
										<input
											aria-label={`${m.label} 모델 폴더`}
											placeholder="절대 경로"
											value={
												paths[`${p.id}:${m.id}`] ??
												p.config.model_paths[m.id] ??
												""
											}
											onChange={(e) =>
												setPaths({
													...paths,
													[`${p.id}:${m.id}`]: e.target.value,
												})
											}
											onBlur={(e) => {
												const path = e.target.value.trim();
												if (path === (p.config.model_paths[m.id] ?? "")) return;
												const next = { ...p.config.model_paths };
												if (path) next[m.id] = path;
												else delete next[m.id];
												void update(p.id, () =>
													daemon.configureProvider(p.id, next),
												);
											}}
										/>
									</label>
									{canPickFolder() ? (
										<Button
											disabled={busy !== null}
											onClick={() => void chooseFolder(p, m)}
										>
											폴더 선택
										</Button>
									) : null}
								</details>
							) : null}
							{p.runs === "local" &&
							m.downloadable &&
							m.availability === "missing" &&
							!p.config.model_paths[m.id] ? (
								<ModelDownloadButton
									provider={p.id}
									model={m.id}
									onComplete={() =>
										void update(p.id, () => daemon.refreshProvider(p.id))
									}
								/>
							) : null}
						</div>
					))}
				</div>
			</section>
		);
	};
	return (
		<div className="provider-browser" data-testid="provider-browser">
			<div className="provider-filters">
				{/* not type="search": Escape would empty it there */}
				<input
					aria-label="모델 목록 검색"
					value={query}
					onChange={(e) => setQuery(e.target.value)}
					placeholder="공급자, 모델, 기능"
				/>
				{!capability ? (
					<Select
						aria-label="기능"
						value={filter}
						onPick={setFilter}
						options={[
							["", "모든 기능"],
							...[
								...new Set((providers ?? []).flatMap((p) => p.capabilities)),
							].map((c) => [c, capabilityLabel(c)] as const),
						]}
					/>
				) : null}
			</div>
			{error ? (
				<p className="warn" role="alert">
					목록을 읽지 못했습니다. 마지막 목록과 선택은 유지됩니다.
					<Button
						onClick={() => {
							setError(null);
							daemon
								.providers()
								.then(setProviders, (e) => setError(errorMessage(e)));
						}}
					>
						다시 읽기
					</Button>
				</p>
			) : null}
			{providers === null && !error ? (
				<Skeleton
					className={configure ? "setting-line" : undefined}
					label="목록 읽는 중..."
				>
					{configure ? (
						<SkeletonRows count={2} />
					) : (
						<>
							<SkeletonBlock height={56} />
							<SkeletonBlock height={56} />
							<SkeletonBlock height={56} />
						</>
					)}
				</Skeleton>
			) : null}
			{providers !== null && visible.length === 0 ? (
				<div data-testid="providers-empty">
					<p>조건에 맞는 공급자나 모델이 없습니다.</p>
					<Button
						onClick={() => {
							setQuery("");
							setFilter("");
						}}
					>
						검색 지우기
					</Button>
				</div>
			) : null}
			{GROUPS.map(({ runs, label }) => {
				const rows = visible.filter((p) => p.runs === runs);
				if (!rows.length) return null;
				const folded = configure && !searching && !unfolded.includes(runs);
				return (
					<Fragment key={runs}>
						<div className="provider-group-head">
							{configure ? (
								<button
									type="button"
									className="provider-group-open"
									aria-expanded={!folded}
									onClick={() =>
										setUnfolded((old) =>
											old.includes(runs)
												? old.filter((id) => id !== runs)
												: [...old, runs],
										)
									}
									data-testid={`providers-group-${runs}`}
								>
									<span className="provider-chevron" aria-hidden="true">
										{folded ? (
											<NextIcon size={14} />
										) : (
											<ChevronDownIcon size={14} />
										)}
									</span>
									<strong>{label}</strong>
									<span>{groupSummary(rows)}</span>
								</button>
							) : (
								<h4 className="provider-group">{label}</h4>
							)}
							{runs === "local" ? (
								<Button
									data-testid="providers-scan-local"
									disabled={scanning || busy !== null}
									icon={scanning ? <LoaderIcon spinning /> : undefined}
									onClick={() => void scanLocal()}
								>
									{scanning ? "이 기기에서 찾는 중..." : "이 기기에서 찾기"}
								</Button>
							) : null}
						</div>
						{folded ? null : rows.map(providerRow)}
					</Fragment>
				);
			})}
			{chosen ? (
				<section
					className="provider-selection"
					data-testid="provider-selection"
					ref={selectionRef}
				>
					<strong>{chosen.model.label}</strong>
					{chosen.model.options.length === 0 ? (
						<p className="dim">이 모델은 추가로 고를 옵션이 없습니다.</p>
					) : null}
					{chosen.model.options.map((o) => (
						<OptionField
							key={o.id}
							option={o}
							value={options[o.id]}
							onChange={(v) =>
								setOptions((prev) => {
									const next = { ...prev };
									if (v === undefined) delete next[o.id];
									else next[o.id] = v;
									return next;
								})
							}
						/>
					))}
					<Button
						variant="primary"
						disabled={busy !== null || !chosen.model.supported}
						onClick={() => void choose(chosen)}
					>
						{onSelect ? "이 작업에 사용" : "모델과 옵션 등록"}
					</Button>
					<Button
						onClick={() => {
							setChosen(null);
							setOptions({});
						}}
					>
						취소
					</Button>
					{selected ? (
						<p role="status">
							{onSelect
								? "작업 모델을 선택했습니다"
								: "등록했습니다. 작업에서 이 모델을 선택하세요"}
						</p>
					) : null}
				</section>
			) : null}
		</div>
	);
}

export function TaskProviderModels({
	title = "모델과 옵션 찾아보기",
	...props
}: {
	capability: string;
	onSelect(model: ModelSummary, voice?: string): void;
	/** The fold's head. Two folds in one panel (the voice and the word-time model) each name theirs. */
	title?: string;
}) {
	const ref = useRef<HTMLDetailsElement>(null);
	return (
		<details className="step-more" ref={ref}>
			<summary>{title}</summary>
			<ProviderBrowser
				{...props}
				onSelect={(m, voice) => {
					props.onSelect(m, voice);
					if (ref.current) {
						ref.current.open = false;
						ref.current.querySelector("summary")?.focus();
					}
				}}
			/>
		</details>
	);
}
