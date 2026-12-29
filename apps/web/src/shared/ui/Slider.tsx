// A value chosen along a line, by a press or a drag anywhere on it and by the arrow keys (glossary UI 부품, #2865): Base
// UI's Slider, which owns the pointer, the keys and `role="slider"`. It lies over what the caller draws and has only its
// mark at the value and its focus ring. A finger that goes up or down over it still scrolls the page.
import { Slider as BaseSlider } from "@base-ui/react/slider";
import type { CSSProperties, ReactNode } from "react";
import s from "./Slider.module.css";

export interface SliderProps {
	value: number;
	min?: number;
	max: number;
	step: number;
	onValueChange(value: number): void;
	/** The value as a screen reader says it. */
	valueText: string;
	/** The mark at the value, in a column as high as the slider. */
	children?: ReactNode;
	className?: string;
	style?: CSSProperties;
	"aria-label": string;
	"data-testid"?: string;
}

export function Slider({
	valueText,
	children,
	className,
	onValueChange,
	"aria-label": label,
	...rest
}: SliderProps) {
	return (
		<BaseSlider.Root
			className={className ? `${s.slider} ${className}` : s.slider}
			onValueChange={(value) => onValueChange(value)}
			{...rest}
		>
			<BaseSlider.Control className={s.control}>
				<BaseSlider.Thumb
					className={s.thumb}
					aria-label={label}
					aria-valuetext={valueText}
				>
					{children}
				</BaseSlider.Thumb>
			</BaseSlider.Control>
		</BaseSlider.Root>
	);
}
