// The sound panel's 온라인 view (#1225): 소리 검색 from inside the editor. A source (Openverse always; Freesound once its
// key is saved, else one short status line), a search field, the license filter (CC0 always, CC BY when turned on),
// and result rows with title, author, length and a license badge. Every call goes to the daemon (GET
// /api/audio-search, its preview route); the page never calls a source. The kind follows the panel: 음악 searches
// music, 효과음 sound effects. + runs `audio_search.fetch` (the file lands in the project with its 출처 기록) and then
// puts the new asset at the playhead like a library sound, one history entry, the new segment selected. While
// Openverse results can show, the notice its terms (section 4) ask for stays at the foot of the view.
import { audioSourcesOf } from "@fishcut/core/library/audio-sources";
import { useEffect, useRef, useState } from "react";
import { type DocumentEditor, insertAtPlayhead } from "@/features/edit";
import type { Playback } from "@/features/playback";
import type { Selection } from "@/features/select-segment";
import {
	type AudioSearchHit,
	type AudioSearchPage,
	type AudioSearchSourceRow,
	DaemonError,
	daemon,
	runJob,
} from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { whileLive } from "@/shared/lib/while-live.ts";
import {
	BrandLogo,
	Button,
	KeyMissingRow,
	SearchIcon,
	Skeleton,
	SkeletonRows,
	Tabs,
} from "@/shared/ui";
import { SoundRow, useListen } from "./SoundRow.tsx";

/** The words Openverse's terms of service (section 4) ask an app using its API to show. */
export const OPENVERSE_NOTICE =
	"Made using Openverse; not endorsed or certified by Openverse";

/** The short badge of each allowed license family; the full name and its condition are the badge's tooltip. */
const BADGES: { readonly [group: string]: string } = {
	cc0: "CC0",
	pd: "PD",
	by: "CC BY",
	"by-sa": "CC BY-SA",
	site: "사이트",
	nc: "비상업",
};

const SEARCH_PROBLEMS: { readonly [code: string]: string } = {
	key_missing: "이 출처는 API 키가 있어야 찾을 수 있습니다",
	key_rejected: "검색 출처의 API 키가 거절되었습니다. 설정에서 키를 확인하세요",
	rate_limited: "출처의 호출 한도에 걸렸습니다. 잠시 뒤 다시 찾으세요",
};

const searchProblem = (error: unknown): string =>
	(error instanceof DaemonError && SEARCH_PROBLEMS[error.code]) ||
	errorMessage(error);

export interface OnlineSoundsProps {
	category: "music" | "sfx";
	projectId: string;
	editor: DocumentEditor;
	playback: Playback;
	selection: Selection;
}

export function OnlineSounds({
	category,
	projectId,
	editor,
	playback,
	selection,
}: OnlineSoundsProps) {
	const kind = category === "music" ? "bgm" : "sfx";
	const [sources, setSources] = useState<AudioSearchSourceRow[] | null>(null);
	const [source, setSource] = useState("");
	const [query, setQuery] = useState("");
	const [result, setResult] = useState<AudioSearchPage | null>(null);
	const [searching, setSearching] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const { playing, loading, listen } = useListen(setError);
	const asked = useRef(0);

	useEffect(
		() =>
			whileLive(
				daemon.audioSearchSources(),
				(all) => {
					setSources(all);
					setSource((s) => s || (all.find((x) => x.default)?.id ?? ""));
				},
				(e) => setError(searchProblem(e)),
			),
		[],
	);

	const isOff = (s: AudioSearchSourceRow) => s.key_required && !s.key_present;
	const usable = (sources ?? []).filter((s) => !isOff(s));
	const off = (sources ?? []).filter(isOff);
	/** The source on screen, when its terms ask for its logo next to its results (Coverr). */
	const brand = usable.find((s) => s.id === source && s.brand_logo);

	// every allowed license (decided 2026-11-15): the daemon's default, so no license filter is sent
	const search = async (page = 1, from = source) => {
		const q = query.trim();
		if (!q || !from) return;
		const ask = ++asked.current;
		setSearching(true);
		setError(null);
		try {
			const got = await daemon.audioSearch({ q, source: from, kind, page });
			if (ask !== asked.current) return;
			setResult((prev) =>
				page > 1 && prev
					? { ...got, items: [...prev.items, ...got.items] }
					: got,
			);
		} catch (e) {
			if (ask === asked.current) setError(searchProblem(e));
		} finally {
			if (ask === asked.current) setSearching(false);
		}
	};

	const insert = async (hit: AudioSearchHit) => {
		setBusy(hit.id);
		setError(null);
		try {
			const job = await runJob(
				projectId,
				"audio_search.fetch",
				{ source: hit.source, id: hit.id },
				() => {},
			);
			const assetId = (job.result as { asset_id?: unknown } | null)?.asset_id;
			if (typeof assetId !== "string")
				throw new Error("받은 소리의 에셋을 찾을 수 없습니다");
			const { doc } = await daemon.getProject(projectId);
			const inserted = await insertAtPlayhead(
				{ doc, editor, playback, selection },
				[assetId],
				"받은 소리 넣기",
				{ bind: category === "sfx" },
			);
			if (!inserted) throw new Error("받은 소리의 에셋을 찾을 수 없습니다");
		} catch (e) {
			setError(searchProblem(e));
		} finally {
			setBusy(null);
		}
	};

	const items = result?.items ?? [];
	/** The list has nothing to show yet: the sources, or a search's first answer. */
	const waiting =
		sources === null
			? "불러오는 중"
			: usable.length > 0 && searching && items.length === 0
				? "찾는 중"
				: null;
	const status =
		waiting !== null
			? null
			: usable.length === 0
				? "쓸 수 있는 검색 출처가 없습니다"
				: result && items.length === 0
					? "찾는 소리가 없습니다"
					: null;
	const more = result?.page_count != null && result.page < result.page_count;
	const searchLabel = category === "music" ? "음악 검색" : "효과음 검색";

	return (
		<section
			className="library-sounds online-sounds"
			aria-label="온라인"
			data-testid={`online-${category}`}
		>
			{usable.length > 1 ? (
				<div className="online-source-chips">
					<Tabs
						look="pill"
						ariaLabel="검색 출처"
						testId="online-sources"
						items={usable.map((s) => ({
							id: s.id,
							label: s.label,
							testId: `online-source-${s.id}`,
						}))}
						value={source}
						onValueChange={(id) => {
							setSource(id);
							setResult(null);
							void search(1, id);
						}}
					/>
				</div>
			) : null}
			{off.map((s) => (
				<div key={s.id} className="library-note">
					<KeyMissingRow
						name={s.label}
						keyName={s.key_names[0]}
						testId={`online-source-off-${s.id}`}
						buttonTestId={`online-source-off-${s.id}-keys`}
					/>
				</div>
			))}
			<form
				className="library-search"
				onSubmit={(e) => {
					e.preventDefault();
					void search(1);
				}}
			>
				<SearchIcon />
				<input
					type="search"
					placeholder={searchLabel}
					aria-label={searchLabel}
					data-testid="online-search"
					value={query}
					onChange={(e) => setQuery(e.currentTarget.value)}
				/>
			</form>
			{error ? (
				<p className="library-note is-error" data-testid="online-error">
					{error}
				</p>
			) : null}
			{waiting !== null && !error ? (
				<Skeleton label={waiting}>
					<SkeletonRows count={4} />
				</Skeleton>
			) : null}
			{status ? (
				<p className="review-empty dim" data-testid="online-status">
					{status}
				</p>
			) : null}
			{items.length > 0 ? (
				<ul className="library-list" data-testid="online-list">
					{items.map((hit) => {
						const key = `${hit.source}/${hit.id}`;
						return (
							<SoundRow
								key={key}
								list="online"
								id={hit.id}
								name={hit.title}
								by={hit.author}
								us={(hit.duration_ms ?? 0) * 1000}
								data-license={hit.license_group}
								playing={playing === key}
								loading={loading === key}
								onListen={() => listen(key, hit.preview)}
								busy={busy}
								onAdd={() => void insert(hit)}
							>
								<span
									className={`license-badge${hit.license_credit === "required" ? " is-by" : ""}`}
									data-testid={`online-license-${hit.id}`}
									title={[
										hit.license_label,
										hit.license_credit === "required" ? "출처 표기 필요" : "",
										hit.license_condition ?? "",
									]
										.filter(Boolean)
										.join(", ")}
								>
									{BADGES[hit.license_group] ?? hit.license_label}
								</span>
							</SoundRow>
						);
					})}
					{more ? (
						<li className="online-more">
							<Button
								data-testid="online-more"
								disabled={searching}
								onClick={() => void search((result?.page ?? 1) + 1)}
							>
								더 보기
							</Button>
						</li>
					) : null}
				</ul>
			) : null}
			{source === "openverse" ? (
				<footer
					className="studio-layers-foot online-notice"
					data-testid="online-openverse-notice"
				>
					{OPENVERSE_NOTICE}
				</footer>
			) : null}
			{brand && result ? (
				<footer
					className="studio-layers-foot online-notice"
					data-testid="online-brand"
				>
					<BrandLogo
						search="audio-search"
						source={brand.id}
						name={brand.label}
						href={
							audioSourcesOf("api").find((x) => x.provider === brand.id)?.url ??
							brand.terms_url
						}
						testId="online-brand-link"
					/>
					에서 찾은 결과. {brand.label} API로 받은 음악은 비상업 이용만 됩니다
				</footer>
			) : null}
		</section>
	);
}
