// 낮음, 평소 수준, 높음 with their counts (#2657). Pressing one keeps its 영상 in the graph, the calendar and the table;
// pressing it again shows all.
import type { MetricsReport } from "@fishcut/core/publishing/metrics-report";
import { count } from "../lib/numbers.ts";
import { TONE_WORD, type Tone } from "../lib/words.ts";
import s from "./ToneButtons.module.css";

const HINT: Record<Tone, string> = {
	low: "평소의 절반 이하",
	middle: "평소의 절반에서 두 배 사이",
	high: "평소의 두 배 이상",
};

export function ToneButtons({
	tones,
	value,
	onPick,
}: {
	tones: MetricsReport["tones"];
	value: Tone | undefined;
	onPick(tone: Tone | undefined): void;
}) {
	return (
		<fieldset className={s.tones} aria-label="평소 대비로 거르기">
			{(["low", "middle", "high"] as const).map((tone) => {
				const { videos, share } = tones[tone];
				return (
					<button
						key={tone}
						type="button"
						aria-pressed={value === tone}
						title={HINT[tone]}
						data-testid={`metrics-tone-${tone}`}
						onClick={() => onPick(value === tone ? undefined : tone)}
					>
						<span aria-hidden="true" className={s.swatch} data-tone={tone} />
						{TONE_WORD[tone]} <strong>{count(videos)}</strong>
						{share === undefined ? null : (
							<span className={s.rate}>{Math.round(share * 100)}%</span>
						)}
					</button>
				);
			})}
		</fieldset>
	);
}
