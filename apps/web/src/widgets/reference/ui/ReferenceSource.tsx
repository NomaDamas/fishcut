// The rest of what a downloaded reference says of where it came from (#904), under its card, which has the title, the
// channel and the link: the source facts 내려받기 left on the asset's props. A reference put in from a file has none, and
// nothing is shown.
import type { Asset } from "@fishcut/core/document";

const ROWS: readonly [string, string][] = [
	["uploader", "올린 사람"],
	["upload_date", "올린 날"],
	["view_count", "조회수"],
	["license", "라이선스"],
	["downloaded_with", "내려받은 도구"],
];

function show(key: string, value: unknown): string {
	return key === "view_count" && typeof value === "number"
		? value.toLocaleString("ko-KR")
		: String(value);
}

export function ReferenceSource({ asset }: { asset: Asset }) {
	const rows = ROWS.filter(([key]) => asset.props[key] !== undefined);
	if (rows.length === 0) return null;
	return (
		<dl className="reference-source" data-testid="reference-source">
			{rows.map(([key, label]) => (
				<div
					key={key}
					className="reference-source-row"
					data-testid={`reference-source-${key}`}
				>
					<dt className="reference-source-label">{label}</dt>
					<dd className="reference-source-value">
						{show(key, asset.props[key])}
					</dd>
				</div>
			))}
		</dl>
	);
}
