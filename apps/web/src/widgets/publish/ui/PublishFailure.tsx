// A failed, uncertain or partly finished publish as the lists show it (#2223): the sentence, then the facts the record keeps.
import { errorMessage, publishFailureLines } from "@/shared/lib";

const STATUS: Record<string, string> = {
	uploading: "보내는 중",
	complete: "끝남",
	failed: "실패(게시되지 않음)",
	uncertain: "불확실(서비스에서 확인)",
};

/** A publish record's status as the lists say it; one this table does not know is shown as it is. */
export const publishStatus = (status: string) => STATUS[status] ?? status;

export function PublishFailureText({
	error,
}: {
	error: { code: string; message?: string; failure?: unknown };
}) {
	return (
		<div className="reference-error" data-testid="publish-failure">
			<div>{errorMessage(error)}</div>
			{publishFailureLines(error).map((line) => (
				<small key={line} style={{ display: "block" }}>
					{line}
				</small>
			))}
		</div>
	);
}
