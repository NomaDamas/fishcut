// The 무료 소리 and 무료 사진, 영상 sections of the settings (#1224, #1260, glossary 받는 곳): the sources downloaded by hand
// (the same list as the sound panel's 받는 곳 view for sound), and the search sources, one line each. A source that needs
// a key has the key's state and menu, or 등록, at the end of its line (KeyControl, the daemon's key service; the value is
// saved in the keychain and never shown again), and the page that gives a key is in that key's dialog (#2589). A source
// that works without one links the page where a key raises its limit. The list and its conditions are
// packages/core/library/sources.json; a source with no key at all shows neither.
import {
	type AudioSource,
	audioSourcesOf,
	visualSourcesOf,
} from "@fishcut/core/library/audio-sources";
import { AudioSourceList } from "@/widgets/library-sounds";
import {
	badgeOf,
	KeyControl,
	KeyDialog,
	KeyFailure,
	KeysError,
	useKeys,
} from "./KeyList.tsx";
import { SettingCard, SettingRow } from "./SettingRow.tsx";

function SourcesSection({
	prefix,
	manual,
	api,
}: {
	/** `sound` or `picture`: the start of every test id. */
	prefix: string;
	manual: readonly AudioSource[];
	api: readonly AudioSource[];
}) {
	const keys = useKeys();
	return (
		<div data-testid={`${prefix}-sources`}>
			<KeysError keys={keys} testId={`${prefix}-sources-error`} />
			<SettingCard
				title="직접 받는 곳"
				data-testid={`${prefix}-sources-manual`}
			>
				<AudioSourceList
					sources={manual}
					testId={`${prefix}-sources-manual-list`}
				/>
			</SettingCard>
			<SettingCard
				title="검색 출처"
				description="영상 안에서 바로 찾아 넣는 곳입니다."
				data-testid={`${prefix}-sources-api`}
			>
				{api.map((s) => {
					const k = s.key_required
						? keys.rows?.find((row) => row.name === s.key_name)
						: undefined;
					// the page that gives a key is in that key's dialog; without the key list there is no dialog to find it in
					const signup =
						!s.key_required || keys.error ? s.key_signup_url : undefined;
					return (
						<SettingRow
							key={s.id}
							data-testid={`${prefix}-source-${s.id}`}
							name={
								<a
									className="source-link"
									href={s.url}
									target="_blank"
									rel="noreferrer"
									data-testid={`${prefix}-source-${s.id}-link`}
								>
									{s.name}
								</a>
							}
							description={
								<>
									{s.condition}
									{k ? <KeyFailure k={k} keys={keys} /> : null}
								</>
							}
						>
							{k ? (
								<div
									className="key-control"
									data-testid={`api-key-${k.name}`}
									data-present={k.present}
									data-state={badgeOf(k).state}
								>
									<KeyControl k={k} keys={keys} />
								</div>
							) : signup ? (
								<a
									className="source-link"
									href={signup}
									target="_blank"
									rel="noreferrer"
									data-testid={`${prefix}-source-${s.id}-signup`}
								>
									{s.key_required ? "키 발급 페이지" : "등록 안내(선택)"}
								</a>
							) : null}
						</SettingRow>
					);
				})}
			</SettingCard>
			<KeyDialog keys={keys} />
		</div>
	);
}

export function SoundSourcesSection() {
	return (
		<SourcesSection
			prefix="sound"
			manual={audioSourcesOf("manual")}
			api={audioSourcesOf("api")}
		/>
	);
}

/** 사진과 영상 검색's sources (#1260): Pexels and Pixabay keys are set here. */
export function PictureSourcesSection() {
	return (
		<SourcesSection
			prefix="picture"
			manual={visualSourcesOf("manual")}
			api={visualSourcesOf("api")}
		/>
	);
}
