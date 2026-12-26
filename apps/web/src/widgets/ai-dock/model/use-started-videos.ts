// Videos a phone began that have no project yet (#2520): Pi plans them in a conversation of their own first, so they are in
// no list the daemon has. This phone keeps the conversations it began, and drops each once it has its project.
import { useEffect, useState } from "react";
import { DaemonError, daemon } from "@/shared/api";
import { readViewSetting, writeViewSetting } from "@/shared/lib";
import {
	plainWords,
	type VideoStatus,
	videoStatus,
} from "../lib/video-status.ts";

const KEY = "fishcut.phone-started";
/** One that never became a video gives way to the ones after it. */
const KEEP = 3;
const POLL_MS = 2500;

export interface StartedVideo {
	/** The conversation it is planned in. */
	id: string;
	/** What the person asked for; undefined while the daemon has no word of it. */
	title: string | undefined;
	status: VideoStatus;
}

function saved(): string[] {
	try {
		const ids: unknown = JSON.parse(readViewSetting(KEY) ?? "[]");
		return Array.isArray(ids)
			? ids.filter((id): id is string => typeof id === "string")
			: [];
	} catch {
		return [];
	}
}
const save = (ids: readonly string[]) =>
	writeViewSetting(KEY, ids.length ? JSON.stringify(ids) : null);

export function rememberStarted(id: string): void {
	save([id, ...saved().filter((other) => other !== id)].slice(0, KEEP));
}

export function forgetStarted(id: string): void {
	save(saved().filter((other) => other !== id));
}

/** What the daemon says of a begun video now. */
type Look =
	| { kind: "there"; video: StartedVideo }
	| { kind: "made"; projectId: string }
	/** The daemon has no such conversation any more. */
	| { kind: "gone" }
	/** The read failed, which says nothing about the video. */
	| { kind: "unknown" };

async function lookAt(id: string): Promise<Look> {
	try {
		const { agent } = await daemon.getAgent(undefined, id);
		if (agent.created_project_id && !agent.running)
			return { kind: "made", projectId: agent.created_project_id };
		const asked = agent.messages.find((m) => m.role === "user")?.text;
		const said = agent.messages.at(-1);
		const action = agent.actions?.at(-1);
		return {
			kind: "there",
			video: {
				id,
				title: asked && plainWords(asked),
				status: videoStatus({
					activity: agent.running
						? { ...(action ? { action } : {}) }
						: undefined,
					talk: said ? { last_message: said } : undefined,
				}),
			},
		};
	} catch (error) {
		return error instanceof DaemonError && [400, 404].includes(error.status)
			? { kind: "gone" }
			: { kind: "unknown" };
	}
}

/**
 * The begun videos, read when the list appears, when a request to one of them has ended, and again while Pi works on one
 * or a read has failed. A row stays through a failed read: it is the only way back to that video.
 */
export function useStartedVideos(
	enabled: boolean,
	/** A request without a project is on its way: a video is being begun, or answered. */
	sending: boolean,
	/** One of them has its project now, so the list of videos is out of date. */
	onMade: (conversationId: string, projectId: string) => void,
): readonly StartedVideo[] {
	const [videos, setVideos] = useState<readonly StartedVideo[]>([]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `sending` reads them again once the daemon has the words
	useEffect(() => {
		if (!enabled) return;
		let live = true;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const read = async () => {
			clearTimeout(timer);
			if (document.hidden) return;
			const looks = await Promise.all(
				saved().map(async (id) => ({ id, look: await lookAt(id) })),
			);
			if (!live) return;
			setVideos((last) =>
				looks.flatMap(({ id, look }) =>
					look.kind === "there"
						? [look.video]
						: look.kind === "unknown"
							? last.filter((video) => video.id === id)
							: [],
				),
			);
			for (const { id, look } of looks) {
				if (look.kind === "made" || look.kind === "gone") forgetStarted(id);
				if (look.kind === "made") onMade(id, look.projectId);
			}
			if (
				looks.some(
					({ look }) =>
						look.kind === "unknown" ||
						(look.kind === "there" && look.video.status.kind === "work"),
				)
			)
				timer = setTimeout(read, POLL_MS);
		};
		void read();
		const shown = () => void read();
		document.addEventListener("visibilitychange", shown);
		return () => {
			live = false;
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", shown);
		};
	}, [enabled, sending, onMade]);
	return videos;
}
