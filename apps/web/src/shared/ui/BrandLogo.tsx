// A search source's own logo, linked to its home page, for a source whose terms ask for it next to its results (the
// Coverr API: "include our logo and make it clickable"). The picture is the source's official file, which the daemon
// reads when this is on screen (`/api/<search>/brand/:source/:variant`); nothing is redrawn or recolored here. The
// source's white file is for a dark screen and its dark file for a light one. If the file cannot be read (offline), the
// source's name stands in as the link text.
import { useState } from "react";
import { themeStore, useStore } from "@/shared/lib";
import s from "./BrandLogo.module.css";

interface Props {
	/** Which search the source belongs to: its daemon route. */
	search: "visual-search" | "audio-search";
	source: string;
	name: string;
	/** The source's home page. */
	href: string;
	testId?: string;
}

export function BrandLogo({ search, source, name, href, testId }: Props) {
	const { theme } = useStore(themeStore);
	const variant = theme === "dark" ? "white" : "dark";
	const [failed, setFailed] = useState<string | null>(null);
	const broken = failed === variant;
	return (
		<a
			className={s.logo}
			href={href}
			target="_blank"
			rel="noreferrer"
			data-testid={testId}
		>
			{broken ? (
				<b>{name}</b>
			) : (
				<img
					src={`/api/${search}/brand/${encodeURIComponent(source)}/${variant}`}
					alt={name}
					data-variant={variant}
					onError={() => setFailed(variant)}
				/>
			)}
		</a>
	);
}
