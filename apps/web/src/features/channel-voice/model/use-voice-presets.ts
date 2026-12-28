import { useCallback, useEffect, useState } from "react";
import { daemon } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { useSettingsSection } from "@/shared/lib/settings-nav.ts";
import { useFocusRevision } from "@/shared/lib/use-focus-revision.ts";
import { whileLive } from "@/shared/lib/while-live.ts";
import type { VoicePresets } from "../lib/voice-names.ts";

export interface VoicePresetsState {
	readonly presets: VoicePresets | null;
	readonly error: string | null;
	/** Reads them again, after a preset was saved or removed. */
	read(): Promise<void>;
}

/**
 * 목소리 프리셋 of this computer, read again when the settings close and when the window gets the focus back. Not asked for
 * while they are not `wanted`.
 */
export function useVoicePresets(wanted = true): VoicePresetsState {
	const [presets, setPresets] = useState<VoicePresets | null>(null);
	const [error, setError] = useState<string | null>(null);
	const settings = useSettingsSection();
	const focus = useFocusRevision();
	const done = useCallback((got: VoicePresets) => {
		setPresets(got);
		setError(null);
	}, []);
	useEffect(() => {
		void [settings, focus];
		if (!wanted) return;
		return whileLive(daemon.voicePresets(), done, (e) =>
			setError(errorMessage(e)),
		);
	}, [wanted, settings, focus, done]);
	return {
		presets,
		error,
		read: async () => done(await daemon.voicePresets()),
	};
}
