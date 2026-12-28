import {
	type ComponentProps,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";
import { formatTime, playFailure } from "@/shared/lib";
import {
	AudioIcon,
	LoaderIcon,
	PauseIcon,
	PlayIcon,
	PlusIcon,
} from "@/shared/ui";

/** One sound at a time from a list: a press plays it, a second press stops it, and leaving the panel stops it. */
export function useListen(setError: (error: string | null) => void) {
	const [playing, setPlaying] = useState<string | null>(null);
	const [loading, setLoading] = useState<string | null>(null);
	const player = useRef<HTMLAudioElement | null>(null);
	useEffect(
		() => () => {
			player.current?.pause();
		},
		[],
	);
	const listen = (key: string, url: string) => {
		player.current?.pause();
		if (playing === key) {
			player.current = null;
			setPlaying(null);
			setLoading(null);
			return;
		}
		const ended = () => {
			if (player.current === audio) player.current = null;
			setPlaying((p) => (p === key ? null : p));
			setLoading((p) => (p === key ? null : p));
		};
		const audio = new Audio(url);
		audio.onended = ended;
		audio.onplaying = () => {
			if (player.current === audio) setLoading(null);
		};
		audio.onwaiting = () => {
			if (player.current === audio) setLoading(key);
		};
		audio.onstalled = () => {
			if (player.current === audio) setLoading(key);
		};
		audio.onerror = () => {
			ended();
			if (player.current === audio) setLoading(null);
		};
		player.current = audio;
		setPlaying(key);
		setLoading(key);
		setError(null);
		void audio.play().then(
			() => {
				if (player.current === audio) setLoading(null);
			},
			(e) => {
				ended();
				if (player.current === audio) setError(playFailure(e));
			},
		);
	};
	return { playing, loading, listen };
}

/** A sound of a list: press its name to hear it, + puts it at the playhead; `children` stand between the two. */
export function SoundRow({
	list,
	id,
	name,
	by,
	us,
	playing,
	loading = false,
	onListen,
	busy,
	onAdd,
	available = true,
	installCommand,
	children,
	...row
}: ComponentProps<"li"> & {
	/** The test ids start with it. */
	list: "library" | "online";
	id: string;
	name: string;
	by: string;
	us: number;
	playing: boolean;
	/** The preview file is still being fetched or buffering. */
	loading?: boolean;
	onListen(): void;
	/** The sound that is being fetched; only one at a time. */
	busy: string | null;
	onAdd(): void;
	/** false: this machine does not have the file. */
	available?: boolean;
	/** The install command the + names when the file is missing (the daemon's spelling, #2278). */
	installCommand?: string;
	children: ReactNode;
}) {
	// mm:ss, as CapCut lists a song
	const length = us > 0 ? formatTime(us).slice(0, 5) : "";
	const Cover = available ? PlayIcon : AudioIcon;
	const press = playing ? "멈추기" : "듣기";
	return (
		<li
			{...row}
			className={`library-row${available ? "" : " is-missing"}`}
			data-testid={`${list}-row-${id}`}
		>
			<button
				type="button"
				className="library-row-main"
				data-testid={`${list}-listen-${id}`}
				aria-pressed={playing}
				aria-busy={loading}
				disabled={!available}
				title={
					!available
						? "이 기기에 파일이 없습니다"
						: loading
							? "미리듣기 불러오는 중"
							: press
				}
				onClick={onListen}
			>
				<span className="library-cover">
					{loading ? (
						<LoaderIcon spinning />
					) : playing ? (
						<PauseIcon />
					) : (
						<Cover />
					)}
				</span>
				<span className="bin-card-text">
					<b>{name}</b>
					<small>{[by, length].filter(Boolean).join(" · ")}</small>
				</span>
			</button>
			{children}
			<button
				type="button"
				className="studio-layer-flag"
				data-testid={`${list}-add-${id}`}
				aria-label="재생 헤드에 넣기"
				title={
					available
						? "재생 헤드에 넣기"
						: `이 기기에 파일이 없습니다${installCommand ? ` (${installCommand})` : ""}`
				}
				disabled={busy !== null || !available}
				onClick={onAdd}
			>
				{busy === id ? <LoaderIcon spinning /> : <PlusIcon />}
			</button>
		</li>
	);
}
