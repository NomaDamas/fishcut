// 프로젝트 묶음 가져오기 on the start screen (#673): the picked .fishcut-bundle file goes to the daemon, which opens it
// as a new project in its projects folder with the same document (CLI `bundle import`). When some asset files did
// not come back, the screen lists them by sha256 before the editor opens: nothing was swapped for them.
import { BUNDLE_EXTENSION, type BundleOmission } from "@fishcut/core/project";
import { useRef, useState } from "react";
import { daemon, type BundleImport as Imported } from "@/shared/api";
import { useWork } from "@/shared/lib/use-work.ts";
import { LoaderIcon } from "@/shared/ui";
import { FileInput } from "@/shared/ui/FileInput.tsx";

/** Why a file is not in the bundle, as people read it (bundle-rules.json ids, `missing`). */
const LEFT_OUT_REASON: { [reason: string]: string } = {
	"library-audio": "라이브러리 오디오라 넣지 않음",
	"other-roots": "프로젝트 폴더 밖의 파일",
	"missing-stem": "분리된 소리 파일이 없음",
	missing: "프로젝트에 파일이 없음",
};

const leftOutLine = (l: BundleOmission): string =>
	`${l.name ?? l.asset_id} (${l.path})${l.sha256 ? ` sha256 ${l.sha256.slice(0, 12)}` : ""}: ${LEFT_OUT_REASON[l.reason] ?? l.reason}`;

export function BundleImport({ onOpen }: { onOpen(projectId: string): void }) {
	const input = useRef<HTMLInputElement>(null);
	const { busy, error, run } = useWork();
	const [done, setDone] = useState<{ id: string; bundle: Imported } | null>(
		null,
	);
	const pick = async (files: FileList | null) => {
		const file = files?.[0];
		if (!file) return;
		await run(async () => {
			setDone(null);
			const r = await daemon.importBundle(file);
			if (r.bundle.missing.length === 0) onOpen(r.project.id);
			else setDone({ id: r.project.id, bundle: r.bundle });
		});
	};
	return (
		<div className="bundle-import" data-testid="bundle-import-section">
			<FileInput
				ref={input}
				accept={BUNDLE_EXTENSION}
				onFiles={pick}
				data-testid="bundle-import-file"
			/>
			<button
				type="button"
				className="mac-start-link"
				disabled={busy}
				onClick={() => input.current?.click()}
				data-testid="bundle-import"
			>
				{busy ? (
					<>
						<LoaderIcon spinning inline /> 프로젝트 묶음 여는 중
					</>
				) : (
					"프로젝트 묶음 가져오기"
				)}
			</button>
			{done ? (
				<div className="warn-band" role="status" data-testid="bundle-missing">
					<p>
						가져온 프로젝트에 없는 파일이 {done.bundle.missing.length}개
						있습니다. 문서는 그대로 이 파일을 가리키므로 같은 파일을 그 경로에
						두거나 편집기에서 바꿉니다.
					</p>
					<ul>
						{done.bundle.missing.map((m) => (
							<li
								key={JSON.stringify([m.asset_id, m.path])}
								data-sha256={m.sha256}
							>
								{leftOutLine(m)}
							</li>
						))}
					</ul>
					<button
						type="button"
						className="mac-start-link"
						onClick={() => onOpen(done.id)}
						data-testid="bundle-open"
					>
						편집기에서 열기
					</button>
				</div>
			) : null}
			{error ? (
				<p className="warn" role="alert" data-testid="bundle-import-error">
					{error}
				</p>
			) : null}
		</div>
	);
}
