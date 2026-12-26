// The one 키 없음 줄 (glossary UI 부품, #1735): a provider or source that needs an API key and has none shows its name,
// "키 없음" and the `API 키 연결` button, in that order, and nothing else. The button opens the settings on the API 키
// section with that key's dialog open, where the key is put in (#2589). The key's own name (the environment variable) is
// never shown.
import type { ReactNode } from "react";
import { openSettings } from "@/shared/lib/settings-nav.ts";
import { Button } from "./Button.tsx";
import s from "./KeyMissingRow.module.css";

/** What both rows are: the name, what it lacks, then the control that ends it. */
export function MissingRow({
	name,
	lacks,
	testId,
	children,
}: {
	name: string;
	lacks: string;
	testId?: string | undefined;
	children: ReactNode;
}) {
	return (
		<div className={s.row} data-testid={testId}>
			<span className={s.text} role="status">
				<span className={s.name}>{name}</span> <span>{lacks}</span>
			</span>
			{children}
		</div>
	);
}

export function KeyMissingRow({
	name,
	keyName,
	testId,
	buttonTestId,
}: {
	/** The provider or source that needs the key, as the screen names it elsewhere. */
	name: string;
	/** The key it needs (a name of api-keys.json); without it the button opens the list. */
	keyName?: string | undefined;
	testId?: string;
	buttonTestId?: string;
}) {
	return (
		<MissingRow name={name} lacks="키 없음" testId={testId}>
			<Button
				onClick={() => openSettings("keys", keyName)}
				data-testid={buttonTestId}
			>
				API 키 연결
			</Button>
		</MissingRow>
	);
}

/** Several 키 없음 줄 of one place (the providers without a key), one under the other. */
export function KeyMissingList({ children }: { children: ReactNode }) {
	return <div className={s.list}>{children}</div>;
}
