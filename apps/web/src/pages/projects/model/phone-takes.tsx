// The 가져가 분석 takes of a phone (#2717), kept above its pages: a page goes away while a download runs. A take that ends
// while its sheet is open goes to the video; else a 휴대폰 알림 says how it ended. The reference a take brought waits
// here for the next prompt of that video. Several may run at once.
import type { DiscoveryCandidateView } from "@fishcut/core/discovery";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { daemon, windowEvents } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { usePhoneNotice } from "@/shared/ui";
import { unreachable } from "../lib/discover.ts";
import { type DownloadPort, followDownload } from "../lib/follow-download.ts";
import { readMemoDraft, savedMemoDraft } from "../lib/memo-drafts.ts";
import { projectNameOf } from "../lib/phone-references.ts";
import { runTake, type Take } from "../lib/run-take.ts";
import { candidateRequest } from "./use-discovery.ts";

export const MAC_UNREACHABLE =
	"Mac에 연결할 수 없습니다. 다시 연결하는 중입니다.";

/** A take as its sheet shows it. */
export interface PhoneTake {
	/** 0..1 while the download says it, else null. */
	progress: number | null;
	lost: boolean;
	/** Why it stopped; undefined while it runs. */
	error?: string | undefined;
}

interface Work extends Take {
	running: boolean;
	stop?: () => void;
	/** The candidate and its memo are saved: the lists of the page that asked are out of date. */
	onSaved(): void;
}

export interface PhoneTakesApi {
	take(key: string): PhoneTake | undefined;
	/** Takes the candidate into `video`, or into a new one. The same take asked twice is one take. */
	start(ask: {
		candidate: DiscoveryCandidateView;
		/** The memo's unsaved words; undefined leaves what is saved. */
		notes: string | undefined;
		video?: { projectId: string; name: string } | undefined;
		onSaved(): void;
	}): string;
	retry(key: string): void;
	/** The sheet of this take is open until the returned function is called. */
	watch(key: string): () => void;
	/** The asset of the reference the next prompt of this video is about. */
	referenceOf(projectId: string): string | undefined;
	/** Makes it about this one, or about none. */
	refer(projectId: string, referenceId: string | undefined): void;
}

const Takes = createContext<PhoneTakesApi | null>(null);

export function usePhoneTakes(): PhoneTakesApi {
	const takes = useContext(Takes);
	if (!takes) throw new Error("usePhoneTakes outside PhoneTakes");
	return takes;
}

const downloadPort: DownloadPort = {
	events: (id) => windowEvents(daemon.eventsUrl(id)),
	read: async (id) => (await daemon.getProject(id)).doc,
	start: (id, url) => daemon.startJob(id, "reference.download", { url }),
};

/** `crypto.randomUUID` is not there on a page without HTTPS. */
const newRequest = () =>
	Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) =>
		n.toString(36),
	).join("-");

const without = <T,>(map: ReadonlyMap<string, T>, key: string) => {
	const next = new Map(map);
	next.delete(key);
	return next;
};

export function PhoneTakes({
	onOpen,
	onMade,
	children,
}: {
	/** Goes to a video. */
	onOpen(projectId: string): void;
	/** A video was made: the lists have it now. */
	onMade(): void;
	children: ReactNode;
}) {
	const notify = usePhoneNotice();
	const [takes, setTakes] = useState<ReadonlyMap<string, PhoneTake>>(new Map());
	const [references, setReferences] = useState<ReadonlyMap<string, string>>(
		new Map(),
	);
	const works = useRef(new Map<string, Work>());
	const watched = useRef(new Set<string>());
	// a take ends long after the render that started it: it speaks to the app as it is then
	const app = useRef({ onOpen, onMade, notify });
	app.current = { onOpen, onMade, notify };
	useEffect(
		() => () => {
			for (const work of works.current.values()) work.stop?.();
		},
		[],
	);

	const run = useCallback((key: string, again = false) => {
		const work = works.current.get(key);
		if (!work || work.running) return;
		work.running = true;
		// the memo may have been saved, or written on, since the press
		if (again) work.notes = readMemoDraft(work.candidate.id);
		const show = (take: PhoneTake) =>
			setTakes((all) => new Map(all).set(key, take));
		show({ progress: null, lost: false });
		void runTake(
			{
				save: async (candidate, notes) => {
					await candidateRequest(candidate, "save", { user_notes: notes });
					if (notes !== undefined) savedMemoDraft(candidate.id, notes);
					work.onSaved();
				},
				make: async (name, request) => {
					const { project } = await daemon.makeProject(name, request);
					app.current.onMade();
					return project;
				},
				attach: (candidate, projectId) =>
					candidateRequest(candidate, "attach", {
						project_id: projectId,
						actor: "human",
					}),
				gone: (error) =>
					error instanceof Error && error.cause === "project_not_open",
				download: (projectId, candidate) => {
					const download = followDownload(downloadPort, {
						projectId,
						candidate,
						onChange: show,
					});
					work.stop = download.stop;
					return download.done;
				},
			},
			work,
		).then(
			({ projectId, referenceId }) => {
				works.current.delete(key);
				setTakes((all) => without(all, key));
				if (referenceId)
					setReferences((all) => new Map(all).set(projectId, referenceId));
				if (watched.current.has(key)) return app.current.onOpen(projectId);
				app.current.notify({
					text: `「${work.name}」에 레퍼런스를 넣었습니다`,
					actions: [
						{ label: "열기", onPress: () => app.current.onOpen(projectId) },
					],
				});
			},
			(failure) => {
				work.running = false;
				const error = unreachable(failure)
					? "Mac에 연결할 수 없습니다."
					: errorMessage(failure);
				show({ progress: null, lost: false, error });
				if (watched.current.has(key)) return;
				app.current.notify({
					text: `「${work.name}」에 레퍼런스를 넣지 못했습니다. ${error}`,
					failed: true,
					actions: [{ label: "다시 시도", onPress: () => run(key, true) }],
				});
			},
		);
	}, []);

	const start = useCallback<PhoneTakesApi["start"]>(
		({ candidate, notes, video, onSaved }) => {
			const key = `${candidate.id}\n${video?.projectId ?? ""}`;
			const had = works.current.get(key);
			if (had) {
				// asked again after it failed: the memo may have changed since
				if (!had.running) Object.assign(had, { notes, onSaved, saved: false });
			} else
				works.current.set(key, {
					candidate,
					notes,
					onSaved,
					request: newRequest(),
					saved: false,
					projectId: video?.projectId,
					name: video?.name ?? projectNameOf(candidate.title) ?? "새 영상",
					running: false,
				});
			run(key);
			return key;
		},
		[run],
	);
	const watch = useCallback((key: string) => {
		watched.current.add(key);
		return () => {
			watched.current.delete(key);
		};
	}, []);
	const refer = useCallback<PhoneTakesApi["refer"]>(
		(projectId, referenceId) =>
			setReferences((all) =>
				referenceId === undefined
					? without(all, projectId)
					: new Map(all).set(projectId, referenceId),
			),
		[],
	);
	const api = useMemo<PhoneTakesApi>(
		() => ({
			take: (key) => takes.get(key),
			start,
			retry: (key) => run(key, true),
			watch,
			referenceOf: (projectId) => references.get(projectId),
			refer,
		}),
		[takes, references, start, run, watch, refer],
	);
	return <Takes value={api}>{children}</Takes>;
}
