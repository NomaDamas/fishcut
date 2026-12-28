// A folder path in one line that keeps its end in view (#1012, QA2 L4): the start gives way with "…" and the last
// folder name, the part that tells two projects apart, always shows. The whole path is the hover title.

/** Split a path into what may shrink and the last folder name ("~/shorts/" + "qa"). */
export function splitPath(path: string): [string, string] {
	const trimmed = path.replace(/\/+$/, "");
	const cut = trimmed.lastIndexOf("/");
	if (cut < 0) return ["", trimmed];
	return [trimmed.slice(0, cut + 1), trimmed.slice(cut + 1)];
}

export function PathText({
	path,
	full,
	className,
	testId,
}: {
	/** What to show (the daemon's display_path, `~` for the home folder). */
	path: string;
	/** The absolute path, for the hover title. */
	full?: string;
	className?: string;
	testId?: string;
}) {
	const [head, tail] = splitPath(path);
	return (
		<span
			className={`path-text mono${className ? ` ${className}` : ""}`}
			title={full ?? path}
			data-testid={testId}
			data-path={path}
		>
			<span className="path-head">{head}</span>
			<span className="path-tail">{tail}</span>
		</span>
	);
}
