// 올릴 채널 (glossary, #2290) of one video as a screen shows it: the channel picked for it, else the one the daemon
// suggests to show first. Read again when the daemon says somebody picked one or the script is in another language
// (`revision`), when the settings close (a channel or its 기본 목소리 may be another one) and when the window gets the
// focus back (the CLI).
import { useCallback, useEffect, useRef, useState } from "react";
import {
	daemon,
	type VideoChannel,
	type VideoChannelAnswer,
} from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { useSettingsSection } from "@/shared/lib/settings-nav.ts";
import { useFocusRevision } from "@/shared/lib/use-focus-revision.ts";

export interface VideoChannelState {
	/** The channels to pick from; null until the daemon answered once. */
	readonly channels: readonly VideoChannel[] | null;
	/** The one the screen shows. */
	readonly shown: VideoChannel | undefined;
	/** It was picked for this video (or none was), it is not only suggested. */
	readonly picked: boolean;
	readonly error: string | null;
	/** Keeps the channel for the video; null: it goes to none. Rejects with the daemon's reason. */
	pick(id: string | null): Promise<void>;
	read(): Promise<void>;
}

/** `wanted` false: a video that is not read aloud, for which nothing is asked. */
export function useVideoChannel(
	projectId: string,
	revision: string,
	wanted = true,
): VideoChannelState {
	const [answer, setAnswer] = useState<VideoChannelAnswer | null>(null);
	const [error, setError] = useState<string | null>(null);
	const settings = useSettingsSection();
	const focus = useFocusRevision();
	// answers can overlap (a pick while a read is on its way): only the last question's counts
	const latest = useRef(0);
	const ask = useCallback((question: Promise<VideoChannelAnswer>) => {
		const mine = ++latest.current;
		return question.then((got) => {
			if (mine !== latest.current) return;
			setAnswer(got);
			setError(null);
		});
	}, []);
	const read = useCallback(
		() =>
			ask(daemon.videoChannel(projectId)).catch((e) =>
				setError(errorMessage(e)),
			),
		[ask, projectId],
	);
	useEffect(() => {
		if (settings || !wanted) return;
		void [revision, focus];
		void read();
		return () => {
			latest.current++;
		};
	}, [read, settings, wanted, revision, focus]);
	const id = answer?.picked ? answer.channel : answer?.suggested;
	return {
		channels: answer?.channels ?? null,
		shown: answer?.channels.find((c) => c.id === id),
		picked: answer?.picked ?? false,
		error,
		pick: (channel) => ask(daemon.pickVideoChannel(projectId, channel)),
		read,
	};
}
