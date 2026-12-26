// The photos and videos of a phone's prompt (#2718): a line each over the words until they are sent, and the pictures
// themselves over the words in the conversation. After a reload the page has no picture of them, and shows the names.
import { desktopMediaKind } from "@fishcut/core/protocol/media-import";
import { type RefObject, useState } from "react";
import { CloseIcon, FilmIcon, MediaIcon } from "@/shared/ui";
import {
	fileAddress,
	type PromptFile,
	type SaidFile,
} from "../model/prompt-files.ts";
import s from "./PhoneFiles.module.css";

/**
 * The picture, or the mark of its kind: a video, a file that is gone, a picture this browser cannot draw. `alone` has no
 * name beside it, so the picture says it, and the mark shows it.
 */
function Picture({
	name,
	file,
	alone = false,
}: SaidFile & { alone?: boolean }) {
	const [broken, setBroken] = useState(false);
	if (file && desktopMediaKind(name) === "image" && !broken)
		return (
			<img
				src={fileAddress(file)}
				alt={alone ? name : ""}
				decoding="async"
				onError={() => setBroken(true)}
			/>
		);
	return (
		<>
			<i aria-hidden="true">
				{desktopMediaKind(name) === "video" ? <FilmIcon /> : <MediaIcon />}
			</i>
			{alone && <span>{name}</span>}
		</>
	);
}

/** What goes with the words; each can be taken out until they are sent. */
export function PhoneFiles({
	files,
	more,
	onRemove,
}: {
	files: readonly PromptFile[] | undefined;
	/** The button that adds files. */
	more: RefObject<HTMLButtonElement | null>;
	onRemove(file: PromptFile): void;
}) {
	if (!files?.length) return null;
	/** The button goes with its line: the focus goes on to the one beside it, or back to where files are added. */
	const leave = (line: Element | null) => {
		const beside = line?.nextElementSibling ?? line?.previousElementSibling;
		const next = beside?.querySelector("button") ?? more.current;
		next?.focus({ preventScroll: true });
	};
	return (
		<ul className={s.files} aria-label="함께 보낼 사진과 영상">
			{files.map((one) => (
				<li key={fileAddress(one.file)}>
					<Picture name={one.file.name} file={one.file} />
					<span>{one.file.name}</span>
					<button
						type="button"
						aria-label={`${one.file.name} 빼기`}
						onClick={({ currentTarget }) => {
							leave(currentTarget.closest("li"));
							onRemove(one);
						}}
					>
						<CloseIcon size={18} />
					</button>
				</li>
			))}
		</ul>
	);
}

/** What went with the words. */
export function SaidFiles({ files }: { files: readonly SaidFile[] }) {
	if (files.length === 0) return null;
	return (
		<ul className={s.said} aria-label="보낸 사진과 영상">
			{files.map((one, index) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: a request's files do not change, and two may have one name
				<li key={index}>
					<Picture {...one} alone />
				</li>
			))}
		</ul>
	);
}
