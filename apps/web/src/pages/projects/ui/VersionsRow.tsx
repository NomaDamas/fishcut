// 영상 버전 (#2205, #2216): the CapCut drafts of one video, unfolded under its card on 모든 영상. Each version shows its
// picture (CapCut's cover, or a frame the daemon draws for a draft with no cover of its own), the draft's name and when it
// last changed. A click opens that draft in the editor, the way a card opens its video: the daemon opens the draft as its
// draft project first, and a draft it cannot read says why here. A version that is open in the daemon has the project menu
// of that project (#2250), because it has no card of its own.
import { type ReactNode, useEffect, useId, useState } from "react";
import { daemon, type ProjectSummary, type ProjectVersion } from "@/shared/api";
import { errorMessage, lastOpenedLabel } from "@/shared/lib";
import { Button, LoaderIcon, Skeleton, SkeletonCards } from "@/shared/ui";
import { VersionPoster } from "./posters.tsx";
import s from "./VersionsRow.module.css";
import wall from "./VideoWall.module.css";

export function VersionsRow({
	project,
	open: openVersions,
	menuButton,
	onOpenProject,
	onClose,
}: {
	project: ProjectSummary;
	/** The projects of the versions that are open in the daemon: a draft project, or one imported from the draft. */
	open: readonly ProjectSummary[];
	/** The "..." button of a project's menu. */
	menuButton(project: ProjectSummary): ReactNode;
	/** Opens a project in the editor: here the draft project of the version. */
	onOpenProject(project: ProjectSummary): void;
	onClose(): void;
}) {
	const titleId = useId();
	const [versions, setVersions] = useState<ProjectVersion[] | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	/** The version the daemon is opening; one at a time. */
	const [opening, setOpening] = useState<string | null>(null);

	// a new `project` is a new read of the daemon's list: the drafts are read again with it
	useEffect(() => {
		let current = true;
		daemon.projectVersions(project.id).then(
			(next) => {
				if (!current) return;
				setVersions(next);
				setProblem(null);
			},
			(failure) => {
				if (current) setProblem(errorMessage(failure));
			},
		);
		return () => {
			current = false;
		};
	}, [project]);

	const open = (version: ProjectVersion) => {
		if (opening) return;
		setOpening(version.id);
		setProblem(null);
		daemon
			.openProjectVersion(project.id, version.id)
			.then(onOpenProject, (failure) =>
				setProblem(`${version.name}: ${errorMessage(failure)}`),
			)
			.finally(() => setOpening(null));
	};

	return (
		<li className={s.row} data-testid="project-versions">
			<div className={s.head}>
				<h2 id={titleId}>{project.name}</h2>
				{versions ? (
					<span className={s.count}>버전 {versions.length}</span>
				) : null}
				<Button onClick={onClose} data-testid="project-versions-close">
					접기
				</Button>
			</div>
			{problem ? (
				<p className="warn" role="alert">
					{problem}
				</p>
			) : null}
			{versions === null ? (
				problem ? null : (
					<Skeleton label="불러오는 중">
						<SkeletonCards count={3} min={160} />
					</Skeleton>
				)
			) : (
				<ul className={s.list} aria-labelledby={titleId}>
					{versions.map((v) => {
						const mine = openVersions.filter((p) => p.version_id === v.id);
						// the draft project first: its menu has CapCut 초안 삭제 (#2084)
						const menuOf = mine.find((p) => p.draft_project) ?? mine[0];
						return (
							<li key={v.id} className={wall.card}>
								<button
									type="button"
									className="project-item"
									title={v.path}
									data-testid="project-version"
									data-picture={v.picture}
									aria-busy={opening === v.id}
									onClick={() => open(v)}
								>
									<VersionPoster url={v.picture_url} name={v.name} />
									<strong className={s.name}>{v.name}</strong>
									<time
										className={s.time}
										dateTime={v.changed_at}
										title={`마지막으로 바뀐 시각 ${new Date(v.changed_at).toLocaleString("ko-KR")}`}
									>
										{opening === v.id ? (
											<>
												<LoaderIcon spinning inline size={12} /> 여는 중
											</>
										) : (
											lastOpenedLabel(v.changed_at)
										)}
									</time>
								</button>
								{menuOf ? menuButton(menuOf) : null}
							</li>
						);
					})}
				</ul>
			)}
		</li>
	);
}
