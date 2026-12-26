// The 그림체 picker (glossary 그림체 프리셋, #1616): "자동" and one chip per preset, each a labelled preview picture (a small
// Codex output committed next to the preset, served by the daemon; the preset's color swatches when it has none). One
// part for AI 이미지 and the Codex 이미지 panel, on the one Radio part (Base UI), so the arrow keys, the tab stop and
// aria-checked come with it. Value null is "자동": the prompt goes out as it is. The list is the daemon's
// (`GET /api/image-styles`), never written here.
import s from "./ImageStylePicker.module.css";
import { Radio, RadioGroup } from "./Radio.tsx";

export interface ImageStyleChoice {
	id: string;
	label: string;
	label_en: string;
	palette: string | null;
	swatches: string[];
	/** The preview picture's address on the daemon; null when the preset has none (the swatches show instead). */
	preview_url: string | null;
}

const AUTO = "auto";

export interface ImageStylePickerProps {
	styles: readonly ImageStyleChoice[];
	/** The picked preset's id; null is 자동. */
	value: string | null;
	onChange(id: string | null): void;
	disabled?: boolean;
	testId?: string;
}

export function ImageStylePicker({
	styles,
	value,
	onChange,
	disabled,
	testId = "image-style-picker",
}: ImageStylePickerProps) {
	return (
		<RadioGroup
			look="chip"
			className={s.grid}
			value={value ?? AUTO}
			onValueChange={(next: string) => onChange(next === AUTO ? null : next)}
			aria-label="그림체"
			data-testid={testId}
		>
			<Radio
				value={AUTO}
				look="chip"
				className={s.option}
				disabled={disabled}
				data-testid={`${testId}-auto`}
				title="그림체를 정하지 않고 프롬프트를 그대로 보냅니다"
			>
				<span className={`${s.frame} ${s.autoFrame}`} aria-hidden="true">
					<span className={s.autoMark}>자동</span>
				</span>
				<span className={s.name}>자동</span>
			</Radio>
			{styles.map((style) => (
				<Radio
					key={style.id}
					value={style.id}
					look="chip"
					className={s.option}
					disabled={disabled}
					data-testid={`${testId}-${style.id}`}
					title={[style.label_en, style.palette].filter(Boolean).join(" · ")}
				>
					<span className={s.frame} aria-hidden="true">
						{style.preview_url ? (
							<img
								className={s.preview}
								src={style.preview_url}
								alt=""
								loading="lazy"
								draggable={false}
							/>
						) : (
							<span className={s.swatches}>
								{style.swatches.map((color) => (
									<span
										key={color}
										className={s.swatch}
										style={{ background: color }}
									/>
								))}
							</span>
						)}
					</span>
					<span className={s.name}>{style.label}</span>
				</Radio>
			))}
		</RadioGroup>
	);
}
