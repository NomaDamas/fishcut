import { useEffect, useId, useRef, useState } from "react";
import { VoicePreviewButton } from "./VoicePreviewButton.tsx";
import { compatibleVoices, type VoiceChoiceProps } from "./VoiceSelect.tsx";
/** One searchable combobox; selection remains a named, language-compatible catalog item. */
export function VoicePicker({
	voices,
	language,
	value,
	onChange,
	disabled = false,
	testId,
	previewProvider,
}: VoiceChoiceProps) {
	const id = useId();
	const input = useRef<HTMLInputElement>(null);
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [active, setActive] = useState(0);
	const available = compatibleVoices(voices, language);
	const selected = available.find((v) => v.id === value);
	const filtered = available.filter((v) =>
		v.label.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
	);
	useEffect(() => {
		void query;
		if (open)
			document
				.getElementById(`${id}-${active}`)
				?.scrollIntoView({ block: "nearest" });
	}, [open, active, id, query]);
	useEffect(() => {
		if (disabled) setOpen(false);
	}, [disabled]);
	const choose = (id: string) => {
		if (disabled) return;
		onChange(id);
		setOpen(false);
		setQuery("");
	};
	const begin = () => {
		setOpen(true);
		setQuery("");
		setActive(0);
	};
	return (
		<div className="voice-picker">
			<input
				ref={input}
				role="combobox"
				className="insp-input"
				aria-label="목소리"
				data-testid={testId}
				aria-expanded={open}
				aria-controls={id}
				aria-autocomplete="list"
				aria-activedescendant={
					open && filtered[active] ? `${id}-${active}` : undefined
				}
				value={open ? query : (selected?.label ?? "")}
				placeholder={
					available.length ? "목소리 선택 또는 검색" : "이 언어의 목소리 없음"
				}
				disabled={disabled || available.length === 0}
				onFocus={begin}
				onClick={() => {
					if (!open) begin();
				}}
				onBlur={() => setOpen(false)}
				onChange={(e) => {
					setOpen(true);
					setQuery(e.target.value);
					setActive(0);
				}}
				onKeyDown={(e) => {
					if (e.nativeEvent.isComposing) return;
					if (e.key === "Escape") {
						e.preventDefault();
						e.stopPropagation();
						setOpen(false);
						setQuery("");
					} else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
						e.preventDefault();
						setOpen(true);
						setActive((old) =>
							Math.max(
								0,
								Math.min(
									filtered.length - 1,
									open ? old + (e.key === "ArrowDown" ? 1 : -1) : 0,
								),
							),
						);
					} else if (e.key === "Enter" && open) {
						e.preventDefault();
						const item = filtered[active];
						if (item) choose(item.id);
					}
				}}
			/>
			{previewProvider && selected?.preview ? (
				<VoicePreviewButton
					provider={previewProvider}
					voice={selected.id}
					label={selected.label}
					disabled={disabled}
				/>
			) : null}
			{open && !disabled ? (
				<div
					className="voice-picker-list"
					role="listbox"
					id={id}
					aria-label="목소리 목록"
				>
					{filtered.length ? (
						filtered.map((v, i) => (
							<div
								key={v.id}
								role="option"
								aria-selected={v.id === value}
								id={`${id}-${i}`}
								className={i === active ? "is-active" : ""}
								onMouseDown={(e) => e.preventDefault()}
								onMouseMove={() => setActive(i)}
								onClick={() => choose(v.id)}
								onKeyDown={(e) => {
									if (e.key === "Enter") choose(v.id);
								}}
								tabIndex={-1}
							>
								<span>{v.label}</span>
								{previewProvider && v.preview ? (
									<VoicePreviewButton
										provider={previewProvider}
										voice={v.id}
										label={v.label}
									/>
								) : null}
							</div>
						))
					) : (
						<span className="dim">검색 결과 없음</span>
					)}
				</div>
			) : null}
		</div>
	);
}
