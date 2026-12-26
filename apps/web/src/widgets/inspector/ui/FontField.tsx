// The 글꼴 row of the 글자 inspector: the project's and the library's families, then the online fonts (glossary 온라인
// 글꼴) of packages/core/library/font-sources.json grouped 눈누 then Google Fonts, each in its popularity order. Picking an
// online font asks the daemon to put that family and weight in the project (`POST fonts/import`, a cache hit after
// the first time) and then sets `font_family` and `font_weight` to what was put there, so the text never names a
// weight its file does not have. A library family (Pretendard) is never offered online: the project file would take
// the library's place. Under the list: the online font's provider as a link to its official page and its one-line
// condition (the #1156 exception), or the loading status or error.
import {
	FONT_PROVIDER_NAMES,
	FONT_SOURCES,
	type FontProvider,
	type FontSource,
	nearestWeight,
} from "@fishcut/core/library/font-sources";
import {
	type DocumentEditor,
	type DraftCase,
	setTextStyle,
	useAskWhenNear,
	useDraftChecks,
} from "@/features/edit";
import { daemon } from "@/shared/api";
import { useWork } from "@/shared/lib/use-work.ts";
import { LoaderIcon } from "@/shared/ui";

/** The online font a family is, unless the library has that family. */
export function onlineFont(
	family: string,
	libraryFamilies: readonly string[],
): FontSource | undefined {
	if (libraryFamilies.includes(family)) return undefined;
	return FONT_SOURCES.find((s) => s.family === family);
}

const PROVIDERS: FontProvider[] = ["noonnu", "google"];

/** Puts an online font's weight nearest `wanted` in the project, then names it on the text: one history entry. */
export function useOnlineFont(o: {
	projectId?: string;
	segmentId: string;
	editor: DocumentEditor;
	family: string;
	weight: number;
}) {
	const { busy, error, run } = useWork();
	const load = async (source: FontSource, label: string, wanted = o.weight) => {
		const { projectId } = o;
		if (!projectId) return;
		const weight = nearestWeight(source, wanted);
		await run(async () => {
			await daemon.importFont(projectId, { source_id: source.id, weight });
			if (source.family !== o.family || weight !== o.weight)
				await o.editor.apply(
					setTextStyle(o.segmentId, {
						font_family: source.family,
						font_weight: weight,
					}),
					label,
				);
		});
	};
	return { busy, error, load };
}

export function FontField({
	family,
	families,
	libraryFamilies,
	online,
	onLocal,
	asks,
}: {
	family: string;
	/** The project's and the library's families (the daemon's text-layout answer). */
	families: readonly string[];
	libraryFamilies: readonly string[];
	online: ReturnType<typeof useOnlineFont> & { enabled: boolean };
	onLocal(family: string): void;
	/**
	 * What `onLocal` sends for a family: in a CapCut draft project every installed family is asked about (from the first hover or focus) and a refused
	 * one is a disabled option with its reason (#1534). An online font is put in the project before its edit, so it is
	 * not asked about (apps/web/README.md 「거절될 컨트롤」).
	 */
	asks?(family: string): DraftCase;
}) {
	const current = onlineFont(family, libraryFamilies);
	const local = families.filter((f) => !onlineFont(f, libraryFamilies));
	if (!current && !local.includes(family)) local.unshift(family);
	// every installed family is asked about (the refusal is per family: one may be in CapCut's cache, another not),
	// from the first hover or focus: every family is a case (useAskWhenNear)
	const near = useAskWhenNear();
	const checks = useDraftChecks(
		Object.fromEntries(
			local.map((f) => [
				f,
				f === family || !asks || !near.asking ? null : asks(f),
			]),
		),
	);
	const sources = online.enabled
		? FONT_SOURCES.filter((s) => !libraryFamilies.includes(s.family))
		: [];
	return (
		<>
			<select
				id="fld-font_family"
				className="insp-select"
				data-testid="field-font_family"
				{...near.props}
				value={family}
				disabled={online.busy}
				onChange={(e) => {
					const picked = e.currentTarget.value;
					const source = onlineFont(picked, libraryFamilies);
					if (source) void online.load(source, "글꼴 바꾸기");
					else onLocal(picked);
					e.currentTarget.blur();
				}}
			>
				{local.map((f) => {
					const refusal = checks.refusal(f);
					return (
						<option
							key={f}
							value={f}
							disabled={refusal !== null}
							{...(refusal ? { title: refusal.reason } : {})}
						>
							{f}
						</option>
					);
				})}
				{PROVIDERS.map((provider) => (
					<optgroup key={provider} label={FONT_PROVIDER_NAMES[provider]}>
						{sources
							.filter((s) => s.provider === provider)
							.sort((a, b) => a.rank - b.rank)
							.map((s) => (
								<option key={s.id} value={s.family}>
									{s.name}
								</option>
							))}
					</optgroup>
				))}
			</select>
			{online.busy ? (
				<small className="dim" data-testid="font-status">
					<LoaderIcon spinning inline size={12} /> 불러오는 중
				</small>
			) : online.error ? (
				<small className="insp-error" data-testid="font-error">
					{online.error}
				</small>
			) : current ? (
				<small className="font-source" data-testid="font-source">
					<a
						href={current.page}
						target="_blank"
						rel="noreferrer"
						data-testid="font-source-link"
					>
						{FONT_PROVIDER_NAMES[current.provider]}
					</a>{" "}
					<span data-testid="font-source-condition">{current.condition}</span>
				</small>
			) : null}
		</>
	);
}
