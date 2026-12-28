// The 오디오 tool's library categories (CapCut-style, #1144): 음악 (the shared library's BGM), 효과음 (its sound effects)
// and 즐겨찾기 (the sounds starred on this device). One list per category with a search field on top; a row has the
// sound's name (and artist), its length, a star and a + that puts it on an audio track at the playhead. The list is
// the shared library's index (`GET /api/library/audio`, packages/core/library/README.md), never an online catalog:
// audio files are not in git, so a sound this machine does not have shows its row with the + off and says how to
// install the library, and a checkout without an index (a public export) shows an empty list that says so.
// The + fetches the library file and hands it to the page's import-and-insert (one history entry, the new segment
// selected), the same path a file dropped on the timeline takes. Pressing a row's name plays it (press again to
// stop); nothing is written while listening. Stars are a view setting of this device (glossary 즐겨찾기), not the
// document.
// 기본 소리 묶음 (#1225): until the person answers once, a small question at the top offers the pinned CC0 sounds;
// 받기 runs `library.install_starter` (they land in 내 라이브러리 and show up in these lists), 나중에 saves the answer.
// An empty list keeps a 기본 소리 받기 button for later.

import { audioSourcesOf } from "@fishcut/core/library/audio-sources";
import { useEffect, useMemo, useState } from "react";
import {
	daemon,
	type LibraryList,
	type LibraryListing,
	runJob,
	type StarterStatus,
} from "@/shared/api";
import { errorMessage, readViewSetting, writeViewSetting } from "@/shared/lib";
import { whileLive } from "@/shared/lib/while-live.ts";
import {
	Button,
	SearchIcon,
	Skeleton,
	SkeletonRows,
	StarIcon,
} from "@/shared/ui";
import {
	FAVORITES_KEY,
	LIBRARY_CATEGORY_LABELS,
	type LibraryCategory,
	libraryRows,
	parseFavorites,
} from "../lib/rows.ts";
import { AudioSourceList } from "./AudioSourceList.tsx";
import { SoundRow, useListen } from "./SoundRow.tsx";

export interface LibrarySoundsProps {
	category: LibraryCategory;
	/** The project a 기본 소리 묶음 job runs from (its document does not change). */
	projectId: string;
	/** Import the file and put it on an audio track at the playhead (the page's import-and-insert). */
	onInsert(file: File): Promise<void>;
}

export function LibrarySounds({
	category,
	projectId,
	onInsert,
}: LibrarySoundsProps) {
	const [list, setList] = useState<LibraryList | null>(null);
	const sounds: LibraryListing[] | null = list?.sounds ?? null;
	const [error, setError] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [favorites, setFavorites] = useState<string[]>(() =>
		parseFavorites(readViewSetting(FAVORITES_KEY)),
	);
	const [busy, setBusy] = useState<string | null>(null);
	const { playing, loading, listen } = useListen(setError);

	const [starter, setStarter] = useState<StarterStatus | null>(null);
	const [taking, setTaking] = useState<number | null>(null);
	const [starterNote, setStarterNote] = useState<string | null>(null);

	useEffect(() => {
		const stops = [
			whileLive(daemon.librarySounds(), setList, (e) =>
				setError(errorMessage(e)),
			),
			whileLive(daemon.starterStatus(), setStarter, () => setStarter(null)),
		];
		return () => {
			for (const stop of stops) stop();
		};
	}, []);

	const takeStarter = async () => {
		setTaking(0);
		setStarterNote(null);
		try {
			const job = await runJob(projectId, "library.install_starter", {}, (j) =>
				setTaking(j.progress),
			);
			const failed = (job.result as { failed?: unknown[] } | null)?.failed;
			if (failed?.length)
				setStarterNote(`${failed.length}개는 받지 못했습니다`);
		} catch (e) {
			setStarterNote(errorMessage(e));
		} finally {
			setTaking(null);
			// the new sounds join the lists; the answer is now saved
			daemon.librarySounds().then(setList, (e) => setError(errorMessage(e)));
			daemon.starterStatus().then(setStarter, () => {});
		}
	};
	const declineStarter = async () => {
		try {
			setStarter(await daemon.declineStarter());
		} catch (e) {
			setStarterNote(errorMessage(e));
		}
	};
	const starterLeft =
		starter !== null && starter.total > 0 && starter.installed < starter.total;
	/** The pack can be taken now. */
	const offered = starterLeft && taking === null;

	const rows = useMemo(
		() => libraryRows(sounds ?? [], category, favorites, query),
		[sounds, category, favorites, query],
	);

	const star = (id: string) =>
		setFavorites((f) => {
			const next = f.includes(id) ? f.filter((x) => x !== id) : [...f, id];
			writeViewSetting(FAVORITES_KEY, JSON.stringify(next));
			return next;
		});

	const insert = async (s: LibraryListing) => {
		setBusy(s.id);
		setError(null);
		try {
			const sound = await daemon.librarySound(s.id);
			const file = await daemon.libraryFile(sound);
			if (!file) {
				setError(`이 기기에 ${s.id} 파일이 없습니다`);
				return;
			}
			await onInsert(file);
		} catch (e) {
			setError(errorMessage(e));
		} finally {
			setBusy(null);
		}
	};

	const empty =
		sounds?.length === 0
			? "이 기기에 라이브러리 색인이 없습니다."
			: category === "favorites" && favorites.length === 0
				? "즐겨찾기한 소리가 없습니다."
				: "찾는 소리가 없습니다.";
	// the note is about the rows on screen, not about sounds a search or the category left out
	const missing = rows.some((s) => !s.available);

	return (
		<section
			className="library-sounds"
			aria-label={LIBRARY_CATEGORY_LABELS[category]}
			data-testid={`library-${category}`}
		>
			<label className="library-search">
				<SearchIcon />
				<input
					type="search"
					placeholder={`${LIBRARY_CATEGORY_LABELS[category]} 찾기`}
					aria-label={`${LIBRARY_CATEGORY_LABELS[category]} 찾기`}
					data-testid="library-search"
					value={query}
					onChange={(e) => setQuery(e.currentTarget.value)}
				/>
			</label>
			{offered && starter.answer === null && category !== "favorites" ? (
				<div
					className="starter-prompt"
					role="dialog"
					aria-labelledby={`starter-title-${category}`}
					data-testid="starter-prompt"
				>
					<b id={`starter-title-${category}`}>
						기본 소리 {starter.total}개를 받을까요?
					</b>
					<small>
						{[
							"CC0",
							starter.sfx ? `효과음 ${starter.sfx}개` : "",
							starter.bgm ? `음악 ${starter.bgm}개` : "",
						]
							.filter(Boolean)
							.join(" ")}
					</small>
					<div className="starter-actions">
						<Button
							data-testid="starter-later"
							onClick={() => void declineStarter()}
						>
							나중에
						</Button>
						<Button
							variant="primary"
							data-testid="starter-take"
							onClick={() => void takeStarter()}
						>
							받기
						</Button>
					</div>
				</div>
			) : null}
			{taking !== null ? (
				<p className="library-note" data-testid="starter-taking">
					기본 소리 받는 중 {Math.round(taking * 100)}%
				</p>
			) : null}
			{starterNote ? (
				<p className="library-note is-error" data-testid="starter-note">
					{starterNote}
				</p>
			) : null}
			{error ? (
				<p className="library-note is-error" data-testid="library-error">
					{error}
				</p>
			) : null}
			{rows.length === 0 ? (
				<>
					{sounds !== null ? (
						<p className="review-empty dim" data-testid="library-empty">
							{empty}
						</p>
					) : error ? null : (
						<Skeleton label="불러오는 중">
							<SkeletonRows count={5} />
						</Skeleton>
					)}
					{offered && starter.answer !== null && category !== "favorites" ? (
						<Button
							className="starter-later-take"
							data-testid="starter-take-empty"
							onClick={() => void takeStarter()}
						>
							기본 소리 받기
						</Button>
					) : null}
					{sounds?.length === 0 ? (
						<AudioSourceList
							sources={audioSourcesOf("manual")}
							testId="library-empty-sources"
						/>
					) : null}
				</>
			) : (
				<ul className="library-list" data-testid="library-list">
					{rows.map((s) => {
						const starred = favorites.includes(s.id);
						return (
							<SoundRow
								key={s.id}
								list="library"
								id={s.id}
								name={s.name}
								by={s.artist || s.id}
								us={s.duration_us}
								available={s.available}
								installCommand={list?.install?.command}
								data-available={s.available}
								playing={playing === s.id}
								loading={loading === s.id}
								onListen={() => listen(s.id, daemon.librarySoundUrl(s.id))}
								busy={busy}
								onAdd={() => void insert(s)}
							>
								<button
									type="button"
									className="studio-layer-flag library-star"
									data-testid={`library-star-${s.id}`}
									aria-pressed={starred}
									aria-label={starred ? "즐겨찾기에서 빼기" : "즐겨찾기"}
									title={starred ? "즐겨찾기에서 빼기" : "즐겨찾기"}
									onClick={() => star(s.id)}
								>
									<StarIcon filled={starred} />
								</button>
							</SoundRow>
						);
					})}
				</ul>
			)}
			{missing ? (
				<footer
					className="studio-layers-foot"
					data-testid="library-missing-note"
				>
					<span>
						+가 꺼진 소리는 이 기기에 파일이 없습니다. 설치된 소리를 먼저
						보여줍니다.
						{list?.install ? (
							<>
								{" "}
								공용 소리 묶음은 터미널에서 <code>{list.install.command}</code>
								로 받습니다.
								{list.install.menu
									? ` 터미널 명령이 없으면 앱 메뉴 「${list.install.menu}」로 먼저 만드세요.`
									: ""}
							</>
						) : null}
					</span>
					{offered ? (
						<Button
							className="starter-later-take"
							data-testid="starter-retry"
							onClick={() => void takeStarter()}
						>
							기본 소리 다시 받기
						</Button>
					) : null}
				</footer>
			) : null}
		</section>
	);
}
