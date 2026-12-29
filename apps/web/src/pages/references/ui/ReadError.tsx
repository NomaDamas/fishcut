// A read of the list that failed: why, and the way to try again. With cards on screen it is one line under them.
import { Button } from "@/shared/ui";
import s from "./references.module.css";

export function ReadError({
	words,
	under = false,
	testId,
	onRetry,
}: {
	words: string;
	/** Cards read before stay above it. */
	under?: boolean;
	testId?: string;
	onRetry(): void;
}) {
	return (
		<div
			className={under ? s.line : s.message}
			role="alert"
			data-testid={testId}
		>
			<p className={under ? s.alert : "warn"}>{words}</p>
			<Button onClick={onRetry}>다시 읽기</Button>
		</div>
	);
}
