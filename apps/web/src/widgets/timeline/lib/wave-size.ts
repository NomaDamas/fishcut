// 오디오 파형 크기 (CapCut식, #1177): how much of a video clip with sound its waveform takes. At 30% (the default) a
// thin band along the bottom under the frame previews, at 60% more of the clip, at 100% the whole clip and no frame
// previews (the clip shows only its sound). A view preference on this device (`model/view.ts`), not a document field,
// chosen in the track settings (the toolbar's 트랙 설정 and a visual track's ... menu).
export type WaveSize = 30 | 60 | 100;

export const WAVE_SIZES: readonly {
	readonly id: WaveSize;
	readonly label: string;
}[] = [
	{ id: 30, label: "30%" },
	{ id: 60, label: "60%" },
	{ id: 100, label: "100%" },
];

export const DEFAULT_WAVE_SIZE: WaveSize = 30;

export function isWaveSize(v: unknown): v is WaveSize {
	return v === 30 || v === 60 || v === 100;
}

/** Whether a video clip with sound keeps its frame previews at this size (all but 100%). */
export const keepsFrames = (size: WaveSize): boolean => size < 100;
