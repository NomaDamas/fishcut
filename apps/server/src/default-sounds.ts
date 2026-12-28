// 기본 소리 (glossary, #2812): the music and the title card's sound a frame is made with, on any machine and without a
// key. Which sound it is, in this order:
//   1. the library sound the frame names (`audio.bgm.library_id`, `audio.card_sfx.library_id`), when this machine has it
//   2. that id's own pin, when it is one of 기본 소리 묶음 (packages/core/library/starter-sounds.ts)
//   3. the pin marked `default_for` this sound, a CC0 file fetched once into 내 라이브러리 when it is first asked for
//
//   GET  /api/projects/:id/default-sounds -> {bgm: {id, name, artist, available, bytes} | null, card_sfx: the same}
//   job  frame.default_sound {role}       -> fetch it when it is not here, and lay it with one history entry
//                                            (`frame.set_bgm`, `frame.set_card_sfx`)
//
// Only the one sound is fetched, not the whole 기본 소리 묶음, and the one-time question about that is left as it is.
import type { VideoDocument } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import {
	FRAME_SOUND_ROLES,
	type FrameSoundRole,
	type StarterSound,
} from "@fishcut/core/library/starter-sounds";
import { type Frame, frameOfDocument, trackOf } from "@fishcut/core/templates";
import { discardGeneratedAudio } from "./audio-generation-jobs.ts";
import type { ImportedSound } from "./default-sounds-work.ts";
import { apiError, badParams } from "./errors.ts";
import { libraryProvenance } from "./generated-asset.ts";
import { only } from "./job-params.ts";
import type { JobType } from "./jobs.ts";
import { findLibrarySound, libraryDirsOf } from "./library.ts";
import {
	type InstalledStarter,
	starterRows,
	starterSounds,
} from "./starter-sounds.ts";
import { userLibraryRoot, writeUserLibraryRows } from "./user-library.ts";

/** The command each sound is laid with, and the name of its history entry. */
const LAID: {
	readonly [role in FrameSoundRole]: { command: string; label: string };
} = {
	bgm: { command: "frame.set_bgm", label: "기본 음악" },
	card_sfx: { command: "frame.set_card_sfx", label: "기본 효과음" },
};

export interface DefaultSound {
	/** Its library id. */
	readonly id: string;
	readonly name: string;
	readonly artist: string;
	/** The file on this machine; without one `pin` is fetched. */
	readonly file?: string;
	/** What it is called in a project once it is here (as the 오디오 tool's library names a file it adds). */
	readonly file_name?: string;
	readonly pin?: StarterSound;
}

/** The sound of `role` a video of this frame gets; undefined when the frame has no such sound or nothing can be had. */
export function defaultSound(
	frame: Frame,
	role: FrameSoundRole,
	dataDir: string,
): DefaultSound | undefined {
	const spec = frame.audio[role];
	// the music goes under every frame with a music track; a card's sound only where the frame has one
	if (role === "bgm" ? !trackOf(frame, "bgm") : !spec) return undefined;
	const dirs = libraryDirsOf(dataDir);
	const pins = starterSounds();
	const here = (id: string, artist = ""): DefaultSound | undefined => {
		const { file, name, file_name } = findLibrarySound(id, dirs) ?? {};
		return file && name !== undefined && file_name !== undefined
			? { id, name, artist, file, file_name }
			: undefined;
	};
	const named = spec?.library_id;
	const own = named === undefined ? undefined : here(named);
	if (own) return own;
	const pin =
		pins.find((p) => p.id === named) ??
		pins.find((p) => p.default_for === role);
	return (
		pin &&
		(here(pin.id, pin.author) ?? {
			id: pin.id,
			name: pin.title,
			artist: pin.author,
			pin,
		})
	);
}

/** `GET /api/projects/:id/default-sounds`: what each button would lay, and whether it has to be fetched first. */
export function defaultSounds(
	doc: VideoDocument,
	dataDir: string,
): { [role in FrameSoundRole]: Json } {
	const frame = frameOfDocument(doc);
	const row = (role: FrameSoundRole): Json => {
		const sound = frame && defaultSound(frame, role, dataDir);
		if (!sound) return null;
		return {
			id: sound.id,
			name: sound.name,
			artist: sound.artist,
			available: sound.file !== undefined,
			bytes: sound.pin?.bytes ?? null,
		};
	};
	return { bgm: row("bgm"), card_sfx: row("card_sfx") };
}

export function defaultSoundJobTypes(dataDir: string): JobType[] {
	return [
		{
			type: "frame.default_sound",
			description:
				"Lay the frame's 기본 소리: role bgm puts the default music under the whole video (frame.set_bgm), role card_sfx the default sound on the title card (frame.set_card_sfx). It is the library sound the frame names when this machine has it, else a pinned CC0 sound of 기본 소리 묶음, fetched once without a key into 내 라이브러리 in the daemon data folder (kept only when its sha256 matches). One history entry; the sound that is there is replaced (params: role)",
			prepare(project, params) {
				only(params, ["role"]);
				const role = FRAME_SOUND_ROLES.find((r) => r === params.role);
				if (!role)
					throw badParams(
						`params.role is ${FRAME_SOUND_ROLES.join(" or ")}: which of the frame's sounds to lay`,
					);
				// a CapCut draft takes no new edit through a job until Proof AC-5 judges the in-place write (AGENTS.md)
				if (project.isDraft)
					throw apiError(
						409,
						"draft_unsupported",
						"a frame's default sound is not laid in a CapCut draft project yet",
					);
				const frame = frameOfDocument(project.doc);
				if (!frame)
					throw badParams(
						"the video has no frame, so no default sound; give it one with frame.apply",
					);
				const sound = defaultSound(frame, role, dataDir);
				if (!sound)
					throw badParams(`frame "${frame.id}" has no default ${role} sound`);
				const { command, label } = LAID[role];
				const lay = (asset: Json | undefined, assetId?: string) => ({
					type: command,
					params: {
						frame: frame.id,
						...(assetId === undefined
							? { asset: asset as Json }
							: { asset_id: assetId }),
					},
				});
				// what the document would refuse (no title card, a locked track) is said before anything is fetched
				const tried = project.apply({
					commands: lay({
						kind: "audio",
						source: {
							root: "project",
							path: "media/imported/default-sound",
							sha256: "0".repeat(64),
						},
						props: { duration_us: 1_000_000 },
					}),
					actor: "system",
					label,
					dryRun: true,
				});
				if (!tried.ok)
					throw apiError(
						422,
						"batch_rejected",
						`the ${role} sound cannot be laid: ${tried.errors[0]?.message ?? "refused"}`,
						{ details: tried.errors as unknown as Json },
					);
				return {
					worker: {
						file: sound.file ?? null,
						file_name: sound.file_name ?? null,
						pin: (sound.pin ?? null) as unknown as Json,
						library_root: userLibraryRoot(dataDir),
						project_dir: project.dir,
					},
					discard: (target, raw) =>
						discardGeneratedAudio(
							target,
							(raw as unknown as FetchedDefault).sound as unknown as Json,
						),
					finish(target, raw, job) {
						const got = raw as unknown as FetchedDefault;
						if (got.installed && sound.pin)
							writeUserLibraryRows(
								dataDir,
								starterRows([sound.pin], [got.installed]),
							);
						const { path, sha256, bytes, name, metadata } = got.sound;
						// the same file again is the asset the project already has, not a second one
						const had = target.doc.assets.find(
							(a) =>
								a.kind === "audio" &&
								a.source?.root === "project" &&
								a.source.path === path &&
								a.source.sha256 === sha256,
						);
						const duration_us = metadata.duration_us ?? 0;
						const record = libraryProvenance(dataDir, sha256);
						const applied = target.apply({
							commands: lay(
								{
									kind: "audio",
									// a sound with a 출처 기록 goes by its title, as a fetched one does; the shared library's keeps
									// its library file name, by which a project bundle leaves it out (core project/bundle-rules.json)
									name: record.provenance ? sound.name : name,
									source: { root: "project", path, sha256, bytes },
									props: { duration_us },
									...record,
								},
								had?.id,
							),
							actor: "system",
							label,
						});
						if (!applied.ok) {
							discardGeneratedAudio(target, got.sound as unknown as Json);
							throw new Error(
								`${label} rejected: ${applied.errors.map((e) => e.message).join(", ")}`,
							);
						}
						return {
							role,
							sound: { id: sound.id, name: sound.name, artist: sound.artist },
							fetched: got.installed !== null,
							path,
							duration_us,
							changed_ids: [...applied.changed_ids],
							entry: (applied.entry ?? null) as unknown as Json,
							job_id: job.id,
						};
					},
				};
			},
		},
	];
}

/** What the worker answers (default-sounds-work.ts). */
export interface FetchedDefault {
	/** The pin it fetched into 내 라이브러리, or null when the sound was on this machine. */
	readonly installed: InstalledStarter | null;
	/** The sound's file in the project. */
	readonly sound: ImportedSound;
}
