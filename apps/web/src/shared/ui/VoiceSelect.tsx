import type { VoiceEntry } from "@fishcut/core/providers";
import { useId, useState } from "react";
import { Select } from "./Select.tsx";
import { VoicePreviewButton } from "./VoicePreviewButton.tsx";

export function compatibleVoices(
	voices: readonly VoiceEntry[],
	language: string,
) {
	return voices.filter(
		(v) => !v.languages?.length || v.languages.includes(language),
	);
}

/** What both voice controls take: this one and the searchable VoicePicker. */
export interface VoiceChoiceProps {
	voices: readonly VoiceEntry[];
	language: string;
	value: string;
	onChange(value: string): void;
	disabled?: boolean;
	testId?: string;
	/** The service the voices belong to; with it a voice that has a free sample gets a 미리듣기 control. */
	previewProvider?: string;
}

/** A voice is always selected from named metadata. Loading/failure never becomes a raw ID input. */
export function VoiceSelect({
	voices,
	language,
	value,
	onChange,
	disabled = false,
	testId,
	previewProvider,
}: VoiceChoiceProps) {
	const id = useId();
	const [query, setQuery] = useState("");
	const compatible = compatibleVoices(voices, language);
	const chosen = compatible.find((v) => v.id === value);
	const filtered = compatible.filter(
		(v) =>
			v.id === value ||
			v.label.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
	);
	return (
		<div className="generation-voices">
			<input
				className="insp-input"
				aria-label="목소리 검색"
				placeholder="목소리 검색"
				value={query}
				onChange={(e) => setQuery(e.target.value)}
				disabled={disabled || compatible.length === 0}
			/>
			<div className="voice-select-row">
				<Select
					id={id}
					className="voice-select"
					aria-label="목소리"
					data-testid={testId}
					value={compatible.some((v) => v.id === value) ? value : ""}
					onPick={onChange}
					disabled={disabled || compatible.length === 0}
				>
					<option value="">
						{compatible.length ? "목소리 선택" : "이 언어의 목소리 없음"}
					</option>
					{filtered.map((v) => (
						<option key={v.id} value={v.id}>
							{v.label}
						</option>
					))}
				</Select>
				{previewProvider && chosen?.preview ? (
					<VoicePreviewButton
						provider={previewProvider}
						voice={chosen.id}
						label={chosen.label}
						disabled={disabled}
					/>
				) : null}
			</div>
		</div>
	);
}
