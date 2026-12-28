# Editing a CapCut draft with `./fishcut capcut`

Use this when the target is a CapCut draft folder (international CapCut, plain JSON), not a Fishcut project. The design, safety rules and limits are owned by `apps/cli/README.md` (section "capcut 편집 명령"); the command list is `./fishcut capcut --help` (registry `apps/cli/src/capcut-edit/commands.ts`). Run it as `python3 <skill-dir>/scripts/fishcut.py run --repo <repository> -- capcut ...` (in fishcut.app: `<program>/bin/fishcut capcut ...`, see the skill's "Resolve production").

## Contents

- Order of work (waiting for the person to close the draft, files in the media panel, before handing a draft over)
- Choosing shots from the person's footage
- Original clips on the timeline
- Display size of rotated footage
- Following a reference video
- Keyframes and moving a picture
- Rendering a draft
- Inserting a generated clip
- Texts, captions, stickers (자동 자막 with `capcut caption generate`)
- Recording what the draft was made from
- Rules
- Checks

## Order of work

For a draft made from the person's footage, finish steps 1 and 4 of 「Choosing shots from the person's footage」 and, after a punch-in, the safe-zone measurement in 「Keyframes and moving a picture」 before the first write. They decide the ranges, the zoom and the offsets, so a draft written before them has to be written again.

1. Read: `capcut show <draft>` prints tracks and 조각 ids, times, speed, volume. It also says `[open in CapCut]`, or `[open in CapCut: unknown]` when Fishcut could not check (lsof gave no answer; an in-place edit is then refused, retryable). Find ids here; never guess them.
2. Preview: add `--dry-run` to the edit. It prints which nodes change and which draft files would be written, and writes nothing.
3. Write a production copy beside the series’ earlier drafts in CapCut’s projects folder. Use `--out <drafts>/fishcut-yymmdd-<topic>` with the local production date and a short topic. If the name exists, use the next free suffix (`-v2`, `-v3`, …). For a project made by `capcut import`, `capcut write <project> --out <drafts> --name <topic>` selects that name and suffix automatically when the destination is the `com.lveditor.draft` folder. The source stays byte for byte. Read the result with `capcut show <new draft>`. When more edits follow, make them on a working copy first (「Before handing a draft over」).
4. Only when asked to change the user's own draft: `--in-place`. It makes `<name>.fishcut-backup-<time>` first in the draft's project in Fishcut's data folder, never beside the draft (the newest 5 are kept, and apart from them the newest 3 start backups `...-start`: the draft before the first write of each Fishcut history, as CapCut or the person left it; the output's `backup` line names the path), and refuses while CapCut has the draft open. `--backup-dir <folder>` puts the backup exactly there and keeps every one. Backups that an earlier Fishcut left beside a draft are the person's: leave them.

If the person is editing this draft in CapCut, prepare assets or a separate preview copy while they work. Describe the copy as a snapshot of the saved draft. CapCut may still hold newer edits in memory. For a change to the original, wait for the person to finish editing and close the draft. Read it again with `capcut show`, locate the intended segment in the latest timeline and rerun the dry run against that version. If the segment was removed or the intended edit is now ambiguous, resolve the target before writing. Honor the CLI's open-draft refusal and leave `.locked` in place. Report a file edit separately from any change observed in the CapCut window.

### Waiting for the person to close the draft

CapCut creates `<draft>/.locked` while the draft is open in its editor and removes it when the person goes back to the project list. Check it before every write: the draft can be open even when the person believes it is not. A file written while the draft is open is lost or overwritten when CapCut saves.

1. Prepare the write first (the command or script, its dry run or syntax check) so it can run at once.
2. Ask the person to close the draft and go back to the project list. Quitting CapCut is not needed. Say that the write starts by itself once the draft is closed, so they do not have to report back.
3. Wait in the background with a bounded loop: poll every second until `.locked` is gone, wait about 3 s for CapCut to finish saving, check that `.locked` is still gone, then run the prepared write. Report a timeout instead of writing. For example (Bash `run_in_background`):

    ```sh
    D=<draft>; for i in $(seq 1 1500); do [ -e "$D/.locked" ] || break; sleep 1; done
    [ -e "$D/.locked" ] && { echo "TIMEOUT: still open"; exit 1; }
    sleep 3; [ -e "$D/.locked" ] && { echo "reopened"; exit 1; }
    <prepared write>
    ```

4. When the wait ends, read the result back (`capcut show`, or the files you changed), then tell the person to reopen the draft and what they should see.

Checking `.locked` alone is not enough: CapCut can keep files of a closed draft open (for example `<draft>/Resources/fishcut-clips/<clip>.mov`) while it sits on the project list or exports other projects, and an in-place write is then refused with `refusing to edit a draft CapCut has open: process N (CapCut) has files of this draft open`. Make the wait condition also require that no CapCut process holds a file under the draft folder (`lsof -p <pid> | grep "<draft>/"` for each CapCut pid) before the write. If CapCut keeps holding them, do not wait for the person to quit CapCut (it may be exporting, and the person waits for nothing): say so at once and write a new copy with `--out <new draft folder>` (the CLI's own suggestion), then tell the person which draft to open.

Never delete `.locked` to get through. A short refusal while the draft is closed can also come from a system indexer (Spotlight `mdworker_shared`) that holds a file for a moment; retry a few times (#1513). In a script of several in-place writes, a refusal can come after earlier writes succeeded: read the draft again (`capcut show`) and continue from what is written, instead of running the whole script again.

### Files in the media panel without a timeline place

No command adds a file to CapCut's media panel only (`asset add` places it on the timeline and does not list it in the panel). CapCut lists an item only when its id is in both `draft_meta_info.json` (`draft_materials`, `type` 0) and `draft_virtual_store.json` (`draft_virtual_store`, `type` 1, `child_id`). When it opens a draft it drops entries of the first file that the second does not name. The reliable route is the person's own 가져오기 in CapCut. If you edit the two files directly, do it only while the draft is closed (above), copy CapCut's own entry shape from a draft where the person imported such a file, back up both files, and report the edit as made outside the CLI.

### Before handing a draft over

The edit commands do not check that the CapCut app opens the result, and a draft that renders correctly in Fishcut can still fail in CapCut. A production copy inside the drafts folder that then took in-place edits ended with `draft_info.json`'s `id` back at the old value while `Timelines/` had the new one, and CapCut would not open it (#1923). A `--out` copy of a draft with stickers kept sticker paths into the draft it came from, a scratch folder CapCut cannot read, so the sticker tracks opened empty (#2065).

Until those issues are closed:

- Make every edit on a working copy outside CapCut's drafts folder, and write into the drafts folder with `--out` only as the last edit. A later change goes to the working copy again and out to the next free suffix (`-v2`, …).
- Place still pictures such as labels and logos with `asset add --photo <file in the video's project folder>` instead of `sticker add`, so the draft points at the original file.

Before telling the person which draft to open, run the check on the written draft. `<draft folder>` is the folder `--out` wrote; `<media folder>` is the folder that holds the footage and other files the draft uses (the video's project folder). The quotes keep a path with spaces such as `User Data` in one piece, and the command itself expands a path that starts with `~/`, also inside quotes. `./fishcut` is the launcher in the Fishcut checkout; from anywhere else run the same arguments through the command in the first paragraph (`python3 <skill-dir>/scripts/fishcut.py run --repo <repository> -- capcut check ...`):

```sh
./fishcut capcut check "<draft folder>" --media-root "<media folder>"
```

1. The bar is `READY` and exit code 0. Exit code 1 means the draft is not ready or a file could not be read (a draft folder that is not there is exit code 1 too, with a `FAIL` line): do not hand it over. Each `FAIL` line names the file and the reason, and a failing media check lists the paths, so read them first. Fix the working copy, write it out again to the next free suffix (`-v2`, `-v3`, … as in the first rule above) and run the check on that draft. Leave the draft that failed where it is and name only the one that passed, so the person does not open the failed one. Exit code 2 means the command line was wrong: correct it and run it again.
2. The reason after a media path says what to do. `missing` or `not a file`: the file is gone or moved, so place the original again from the video's project folder. `in a temporary folder` or `inside another draft`: copy the file into the video's project folder and place that copy. `outside the draft and the --media-root folders`: the file lies in a folder you did not pass, so move it into one, or pass its folder if CapCut can read it.
3. It reads files only. One id: `id` in `draft_info.json`, the folder name under `Timelines/`, `id` in that folder's `draft_info.json`, `main_timeline_id` in `Timelines/project.json` and `timelineIds` in `timeline_layout.json` are the same value. Media: every media `path` in `draft_info.json` and in that copy exists, lies in the draft or under a `--media-root` folder, and is not in a temporary folder or inside another draft.
4. Pass `--media-root` once for each folder the media comes from. Without it the check only rules out temporary folders and other drafts, so a path into a folder you did not mean to use passes.
5. Say whether you opened the draft in CapCut. If you did not, say that only the file check was done, for example: "`fishcut-261222-demo-v2` passed the file check (`READY`); I did not open it in CapCut."
6. If you cannot run the command (the Fishcut app's chat cannot call `capcut` commands yet, #2462), read the files named in item 3 yourself and say that the command was not run and the check was done by hand.

## Choosing shots from the person's footage

When the person hands over several takes, pick every cut from a log of all of them, not from the first range that looks usable.

1. Log every take before placing a clip. Make timestamped contact sheets (2 frames a second is enough to see actions) and measure camera shake and sharpness per second, so handheld drift, refocusing and camera handling are known. Note per take what happens when: actions, framing, and what each screen shows.
2. Write what each cut has to show for the story (the key press, the screen answering, the payoff pose) and find the frames that actually show it. A screen the story depends on must visibly change in the chosen range; a frozen screen does not say "it answered".
3. Plan the cuts as a chain. Where one cut leads into the next, match the end of one to the start of the other: the same object at the same spot on screen, the action carried over, or the eyeline. Keep what stays in view the same across the join: a screen that shows a game in one cut must not show a film in the next, so take the joined cuts from takes where it matches. Check the zoom target too: a punch-in says what matters, so aim it at the subject of the line, not at whatever is brightest.
4. Before writing, render the first and last frame of every planned cut at its planned zoom with the safe zones drawn, and look at each join. After writing, play the sequence (`capcut render`, or an ffmpeg recreation of the same ranges, speeds and zooms when the render fails) and check every join again.
5. Record the log, the choice for each cut and the reason in the video's project notes, so the next edit starts from it.

## Original clips on the timeline

The person goes on editing the draft in CapCut: they trim, retime, reframe and colour from the source. A pre-rendered file takes that away, so the draft keeps the original file and only the timeline carries the edit.

- Place the original file with `capcut asset add --video|--photo|--audio <file>`. Do not cut, retime, resize, re-encode or composite it with ffmpeg or a script and place the result.
- Edit with 조각 values: the source range (`--range`, `segment split`, `segment trim`), `segment speed`, `segment transform`, `segment crop` and `audio volume`.
- When a scene or a song already exists as a clip, use that file. Do not redraw or re-create it.
- When CapCut or Fishcut cannot read the original, or the edit has no command, say so and ask before converting or pre-rendering. Do not convert as a precaution.
- `asset add` does not list the file in CapCut's media panel (「Files in the media panel without a timeline place」). Say so when the person expects it there.
- Put a sound fade on an audio track 조각, not on a video 조각. When the fade belongs to a video's sound, place that sound with `capcut asset add --extract <file>`, mute the video 조각 (`audio volume`), and give the extracted 조각 the fade (`audio fade`). `audio fade` accepts a video 조각, but in one production a fade set on video 조각 was gone after the person edited and saved the draft in CapCut, twice; fades on extracted audio 조각 stayed after the next CapCut save, and every fade that CapCut itself had written in other drafts was on an audio track 조각. Whether CapCut drops it or the edit removed it was not reproduced in isolation (2026-12-08).
- Generated overlays and effect clips (「Inserting a generated clip」) are new material, not an edited original. An ffmpeg render made only to check the result never goes into the draft.

## Display size of rotated footage

Phone and Blackmagic clips are often stored as landscape pixels with a rotation tag: the file says 3840x2160 and rotate -90, and the picture is 2160x3840. Set the asset width and height to that displayed size and the segment scale to 1. Scaling the stored landscape size up to cover a portrait canvas enlarges the short side, so the picture looks soft. Read the rotation from the file before the first placement.

## Following a reference video

When the person asks to remake a reference video, the reference is the spec. A difference they did not ask for reads as a mistake, not as an improvement.

- Copy every on-screen text word for word: the same words, letter case, punctuation and line breaks (a lowercase "i" stays lowercase). Do not reword, shorten or translate it; if the words may be hard for this video's viewers to read (a pun, a set phrase, another language), keep them as copied and show the person the alternatives as candidates ([text candidates](visual-production.md#영상-위-글자와-얹는-그림)).
- Match the look of each text by measuring, not by eye. On a reference frame where the text is fully shown, measure the text block's width as a share of the canvas width, its vertical position, its cap height, the thickness of the letter strokes against the cap height (this picks the weight), and the outline width. Choose the font family, width (condensed or not) and weight with the font file (`capcut text font`), size and outline with `capcut text style`, and position with `capcut segment transform` (or `--x`/`--y` on `text add`).
- Before handing over, put a frame of the draft at the same moment next to the reference frame, measure the same numbers, fix what differs and compare again. When the text uses a custom font file (`capcut text font`), take that frame from a CapCut export or a CapCut screenshot: `capcut render` can draw a fallback font in its place without saying so. Before an export exists, draw a still from the same font file at the measured size.
- Use a `capcut render` frame only to check position and size, and only for fonts it draws. When it draws a fallback font or fails (for example on a draft with an HLG LUT, #1506), say so; that frame is not proof.
- To judge what a viewer sees of a 조각 (burned-in text, a logo, what is cut off at an edge), take the frame from `capcut render`, a CapCut export, or an ffmpeg recreation that applies all of the 조각's scale, x/y, flip and crop from `capcut show --json`. A frame cut from the source with only the flip applied once showed burned-in text that the draft's 1.28 zoom and y offset had already pushed off the canvas, and the report asked to fix a problem the video did not have (2026-12-08).
- Say how the reference relates to its source (mirrored, scaled, cropped, shifted in time) only after measuring it: correlate a reference frame with the source frame and its mirror, at several offsets. A claim made by eye can be wrong: a reference that looked mirrored measured as not mirrored, at the same scale and one frame late (correlation 0.999, 2026-12-08).
- Check a placement by a path that does not share the code that made it. Find the placed picture in rendered frames and compare it with the tracked thing in the reference frames, both measured on the pixels. Do not compare the render with the keyframe values or tracking template that produced them: a label template cut 34 px too high was once used both to place and to check a label, so the error passed (2026-12-08). `capcut render` draws one frame late against a CapCut export (#2097): its frame i shows source frame i-1, so compare it with source frame i-1.
- Anything the reference does not have (an extra effect, a freeze frame, a transition, changed words, changed timing) is a proposal. Ask first and say what it would change; do not add it by default.

## Keyframes and moving a picture

- For phone footage of a screen, use one fixed punch-in for the whole take and let the camera's own handheld drift be the movement. A picture that slides to follow menus and typing reads as mechanical. Move it only when the person asks, and then with a curve (next bullets).
- Take the id of a 조각 you just added from the `add segment <id>` line (or the JSON result) that `capcut asset add` prints. Do not pick it by position from `capcut show`: the order of tracks there is not the order you added them, and a script that took the last 조각 got the song instead of the picture.
- When a 조각 has a non-zero x or y and you add keyframes for one of them, add keyframes for the other at the same times with the 조각's current value (`props.x`/`props.y` from `capcut show --json`). Otherwise the CapCut app shows the picture jumping to the centre between keyframes.
- Add all keyframes with `capcut keyframe add` and no `--ease`. Then give a curve with `capcut keyframe ease --at <earlier keyframe>`, only where the next keyframe has a different value. A curve on the last keyframe, or between two equal values, is answered `needs_mapping` (#1507).
- After a punch-in or a move, find the words the video depends on (a typed prompt, the first line of an answer, a caption on screen) in a frame of every 조각 at its final scale and position. Measure their pixel rows against the strictest margins for the target platform in `packages/core/templates/safe-zones.json`, not against the offset you applied.
- When one offset cannot keep both the early and the late words inside the margins, give the 조각 before and after a screen change their own offsets, so the jump is hidden by the change.
- After a move, check what comes into view at the frame edges (hands, a keyboard) and report it.

## Rendering a draft

Run `./fishcut capcut render <draft> --out <new.mp4> --json`. The daemon renders an imported temporary project and the command reports the output path, frame count, unsupported resources and other drawing differences. An existing output is refused. Use `--project-out <new folder>` to retain the imported project for inspection. The [CLI guide](../../../../apps/cli/README.md#capcut-초안-렌더) lists options and exit codes.

Judge colour changes (`capcut adjust set|hsl|curves|wheels`, `capcut lut set`) on a CapCut export, not on a `capcut render` frame or the draft's `draft_cover.jpg`. The renderer's colour formulas are still an unverified model, so the same values can look brighter, darker or a different temperature in CapCut. Before the person exports, say that a render frame is an estimate and that the colour still needs checking in CapCut.

When a draft uses a chroma key (`capcut chroma set`), do not publish the `capcut render` file directly. First compare its frames with the source clip: check that areas meant to stay opaque have not become see-through and that no straight line appears where the layer below ends. Then compare with a CapCut export; if there is none, make an ffmpeg composite of the same layers and say that CapCut's own result is unverified. On a green-screen clip keyed with `#00FF00` at strength 0.5 and edge 0.3, the render made the grey asphalt partly transparent and left a horizontal line across the frame (2026-12-16). That draft was not exported from CapCut, so whether CapCut does the same is unknown.

When a CapCut export is available, follow the production guide to verify its provenance and compare the two exports. [CapCut export comparison](WORKFLOW.md#capcut-내보내기와-비교)

## Inserting a generated clip

`capcut insert <draft> (--clip <file> | --hf <HyperFrames composition dir> | --three <composition dir that loads three.js>) --at <time> [--duration <t> | --range <in>-<out>] [--track new|<id>] [--out ... | --in-place]` puts a picture clip on a video track. Same order as above: `--dry-run` first (only with `--clip`; `--hf` and `--three` render first), then `--out`. Transparent clips are written as ProRes 4444 `.mov` by default. `--alpha-format webm` writes VP9 alpha. Fishcut can render both formats. The clip is copied into the draft (`Resources/fishcut-clips/`). Whether the CapCut app opens it is recorded by `./fishcut capcut proof --ac 5`, not by this command.

## Texts, captions, stickers

`capcut text add|caption add <draft> --text <words> --at <t> --duration <t> [--track new|<id>] [--size <n>] [--color #RRGGBB] [--x <n>] [--y <n>] [--font <file>]` makes a text or caption 조각 (size is CapCut's size unit). `capcut text style|caption style <draft> --segment <id> [--size] [--color] [--align left|center|right] [--italic on|off] [--underline on|off] [--outline-color #RRGGBB|none] [--outline-width] [--background #RRGGBB|none] [--shadow #RRGGBB|none] [--letter-spacing] [--line-spacing]` changes the look of one text in CapCut's own units; `capcut text font <draft> --segment <id> --font <file>` sets the font file; `capcut sticker add <draft> --image <png|webp|jpg> --at <t> --duration <t>` adds a still sticker (a later `--out` copy keeps its path into this draft, #2065: see 「Before handing a draft over」). Same write rules and order as above (`--dry-run`, then `--out`). The words of an existing text are `capcut text set`. Text effects, text templates, text on a path and animated stickers are not supported (`docs/capcut/unsupported.md`). Captions from what the draft's recorded sound says come from `capcut caption generate` (「자동 자막 on a draft」 below).

### Position, size and centring

- x and y count from the canvas centre in half the canvas width and half the canvas height (on 1080x1920, x 1 is 540 px and y 1 is 960 px).
- The y direction differs by command (#1507). `text add --y` takes CapCut's value, where up is +. `segment transform --y` takes Fishcut's value, where down is +, and the draft stores its negative (`docs/capcut/field-map.md`). `capcut show --json` gives Fishcut's value (`props.y`), the same as `segment transform` takes; `draft_info.json` (`clip.transform.y`) gives CapCut's value, so flip the sign of a value read from that file. Read the result back after the write.
- Text size is an estimate until an export confirms it. A calibration on an earlier draft with TikTok Sans gave a cap height of about size x 3.31 px on a 1080-wide canvas; the em of about size x 4.705 px follows from that font's cap-height ratio (0.705), it was not measured. The px-per-size factor differs per font and a cap-height ratio does not predict it closely: another font can render far larger at the same size (more than 1.3x on a 1080-wide canvas), so a block sized for a width target can overflow the safe zone. Before choosing a size for a width target, measure the factor for the chosen font (or measure the first CapCut export) and correct the size; do not reuse another font's factor. `capcut render` draws a default font when it cannot read the font file, so when it reports that the font was not drawn, do not trust its text size. A picture at `--scale 1` was as wide as the canvas on one export; check again for a picture taller than the canvas ratio.
- `capcut render` can also draw the same text size narrower than CapCut does (about 0.84 times on one font: Georgia Bold, outline 0.08, where size 12.4 measured 822 px in the render and 978 px in CapCut). Do not report a margin or safe-zone fit measured from a render as safe. Say it is unverified until the person has seen the draft in CapCut, and leave the margin that a smaller size gives. The person edits and exports in CapCut; the export is theirs to make, not a step you can run.
- Centred means centred on the canvas centre line (x 540 on a 1080-wide canvas), not on the centre of the safe zone. The safe zone is not symmetric (the right margin is larger), so a block centred on it looks shifted left. A person corrected exactly this.
- A line made of several 조각 (an icon picture beside a text) is centred as one block. Draw the words from the same font file at the computed size (Pillow is enough), measure the block's width with the outline, and place each 조각 so that the block's centre is on the canvas centre.
- Check the block against the strictest margins in `packages/core/templates/safe-zones.json`. When a centred block crosses the safe zone, do not move it off centre without asking. Show the person the overshoot in px and the choices (a smaller size, shorter words, or keeping it), and let them choose.
- The centre line is the default place for a text or caption, also when a picture over the footage (a hand, a sticker, a cutout) overlaps it. Keep the text there and report the overlap if it matters; do not move it sideways to clear the picture unless the person asks for that. The person keeps texts centred by default, so a text stays in one place from cut to cut.
- Until `capcut render` can draw the draft (#1506) and a cut sheet exists (#1524), check placement on a still drawn from the same font file over a frame of the footage, with the safe zones drawn, and say that it is a mock-up, not a CapCut frame.

### 자동 자막 on a draft

`capcut caption generate <draft> [--track <id|@N>[,<id|@N>...]] [--language ko|en] [--model <id>] [--max-chars <n>] [--replace] [--size <n>] [--color #RRGGBB] [--outline-color #RRGGBB --outline-width <n>] [--x <n>] [--y <n>] [--out <new draft> | --in-place] [--json]` runs the daemon's 자동 자막 job on the draft (#1716). The daemon hears the recorded sound the draft plays and puts what is said in as CapCut caption 조각 on a `자막` track. The job writes the draft once at its end: one backup and one history entry, so one `capcut undo` takes the whole run back. There is no `--dry-run` because the words come from the transcriber, so write to a copy first (`--out`), read it with `capcut show`, and change the person's draft only when asked. The [CLI guide](../../../../apps/cli/README.md#자동-자막-capcut-caption-generate) owns the details.

- `--track`: the tracks to hear, as ids (8 characters or more) or `@N` in `capcut show`'s order, joined by commas (`--track @2,@5`). A second `--track` flag replaces the first, so join them in one flag. Without it, every track that sounds is heard.
- `--max-chars <n>`: at most n characters in one caption, spaces and punctuation counted. A single longer word is a caption on its own. `--max-chars 1` puts one heard word in each caption and starts it on the frame where that word starts (0-33 ms early at 30 fps); use it to read where words start.
- Look: the flags and CapCut units of `capcut caption add|style`. `--size` is the number in CapCut's size box (default 6), `--color`, `--outline-color` and `--outline-width` go together, `--x` and `--y` are in half canvas units with up as + (the default caption place is y -0.73; give a negative value with `=`, as in `--y=-0.36`). A box (`--background`) and a font are not taken: change them after the run with `capcut caption style` or `capcut text font`.
- `--replace` deletes captions before the new ones go in. Without `--track` it deletes them on every unlocked `자막` track. With `--track` it deletes only those on the track this run writes to, which is the first unlocked `자막` track. It does not tell speakers apart: two speakers whose lines do not overlap share that track, so a second run with `--replace` deletes the first speaker's captions too. Give `--replace` to the first run only. To run one speaker again, `capcut undo` back past both runs and run both again.
- A word after a pause starts at the end of that pause (the job measures the pauses of each file it hears).
- Result: the fields of any edit (`changes`, `backup`, `history`, `target`, `verified`, `warnings`) and `job`. In `job`:
    - `files`: the files heard. Several 조각 that play one file count once.
    - `pauses_measured`: how many of those files had their pauses measured. A file that could not be measured is also named in `warnings`, and no word start in it is moved.
    - `starts_moved`: of the words placed on the timeline, how many were moved to the end of the pause before them.
    - `heard_words`: the words placed on the timeline. Words of a file outside the ranges the timeline plays are not counted.
    - `captions`: the caption 조각 written. `removed`: the captions `--replace` deleted first.
    - Without `--json` the first line says the same, for example `3 captions from 6 heard words in 1 file; 0 starts moved to a pause's end (pauses measured in 0 of 1)`.
- `usage` (a bad flag) and `not_found` (no such track) come before anything is heard. `job_failed` means the job did not finish and the draft was not written.

Two speakers in one production draft, each with their own track and colour. The first run writes a working copy outside the drafts folder and the second writes the dated copy (「Before handing a draft over」):

```sh
./fishcut capcut show <draft>    # the person's voice is on @2, the voice-over on @4
./fishcut capcut caption generate <draft> --out <work>/<topic> --track @2 --language en --max-chars 12 --replace --json
./fishcut capcut caption generate <work>/<topic> --out <drafts>/fishcut-261204-<topic> --track @4 --language en --max-chars 12 --color '#FFD60A' --json
./fishcut capcut show <drafts>/fishcut-261204-<topic>
```

Both runs write to the same `자막` track when the two speakers do not talk at once; the colour tells them apart. Read the result with `capcut show` and check where captions start against the sound before handing it over.

## Checking loudness

`./fishcut capcut loudness <draft> [--json]` measures the whole mix of a draft without a render (#1647). It reads the files only (no daemon) and never changes the draft. It rebuilds the mix from the draft's sound files with Fishcut's mixer (volume, fades, speed with the pitch kept, 음량 맞춤), sums it without a limiter, and reads it with the pinned ffmpeg `ebur128`. It prints, for the whole mix, each track and each asset kind (audio, video): integrated loudness (LUFS), loudness range (LU), true peak (dBTP) and the highest momentary loudness; then each 조각 mixed alone at its place: id (first 8 characters; `capcut audio volume --segment` takes them), time, volume dB, speed, highest momentary loudness, integrated loudness and true peak, with the loudest and the quietest marked. A 조각 that cannot sound is listed with its reason (`volume_zero`, `track_muted`, `disabled`, `no_audio_stream`, `silent`, `unreadable`), and `unmeasured` lists video and audio 조각 whose media is missing or refused, which are not in the mix (a sticker or an effect carries no sound and is not listed).

To check and balance the levels:

1. Run it and read the numbers as a rebuilt mix, not as a CapCut export: say so in the report (the output and `--json` carry `measured: "rebuilt_mix"`). A sum over 0 dBFS shows as a true peak over 0 dBTP, which a CapCut export may clip or limit.
2. A 조각 marked `stretched` plays at a speed other than 1 with the pitch kept. Fishcut's mixer stretches it with overlapping windows that cancel part of the sound (a 440 Hz sine at 1.05x reads 3 dB low), so speech reads lower than it does through a level-keeping time stretch such as ffmpeg `atempo`. Treat those 조각, and the whole mix when they dominate it, as the least certain part, and prefer the CapCut export when you have one.
3. Compare the groups you care about by their momentary maximum (voice-over against camera against effects) and change volumes with `capcut audio volume --segment <id> --volume=<n>db`, then run it again. Report before and after, the reference level you balanced against and why. A 조각 shorter than 400 ms is read with silence around it and sits below the same sound held longer: read its true peak.
4. Measure the export again when the person gives you one (`./fishcut compare` compares two files only).

## Recording what the draft was made from

Link every draft you make or edit for a video to that video's Fishcut project, so its references (the ones the person gave or picked, added there by WORKFLOW's 제작 불변 규칙), the analysis and the sounds used stay recorded and show in Fishcut even if the draft is deleted or rebuilt. The Fishcut project is the record; nothing is put in the draft folder.

- Add `--project <Fishcut project folder>` to every edit that writes the draft (`asset add --audio|--extract`, `music add`, `sfx add` most of all). After the write it links the draft it wrote and records each sound it plays: the sound of a reference video, an entry of the local sound kit, a file of 소리 검색, or a file of the person's, found by sha256.
- A draft edited before, or edited without the flag: `capcut link <draft> --project <dir>`. It is safe to repeat; records are added or updated, never removed.
- Read it with `capcut show <draft> --project <dir>`: the references (link, uploader, date; a reference added from a file has none), the analysis notes (read them with `notes --reference <id> --project <dir>`) and the draft's sounds with their sources.
- Never guess the project: use `--project` only for this video's project, and ask when two fit. When the video has none, create one with `create --name <video name>` (no frame) and add its references before linking. Details: `apps/cli/README.md` ("초안 연결과 소리 기록").

## Rules

- Existing drafts in CapCut's drafts folder (`~/Movies/CapCut/User Data/Projects/com.lveditor.draft/`) are the person's. Default to `--out`; inside that folder use a new `fishcut-yymmdd-<topic>` for production. The `fishcut-test-*` prefix is reserved for tests. Never decrypt, never edit by hand, never copy a draft into a repository or an issue.
- Times carry a unit (`1.5s`, `1500ms`, `1500000us`); a bare number is refused. Once CapCut has saved the draft, its times are snapped to frames (6.188s becomes 6.2s): read the real start and end from `capcut show` before placing a clip next to another one, or it overlaps by a few ms and lands on a new track. A negative volume needs `=`: `--volume=-6db`.
- `needs_mapping` is an answer, not a failure to work around: the codec does not write that field into CapCut's draft yet (the message names the row, or lists the Fishcut-only values that would land only in `fishcut.json`). The screen refuses the same edits with the same words (`draft_unsupported`). Do not edit `draft_info.json` or `fishcut.json` to force it. Report the command and the row.
- Turning a leftover value off (one that is only in `fishcut.json`, for example from an earlier edit made on the screen) is written. A warning `fishcut.json also changes: ...` means part of the edit reached CapCut's files and the listed values are Fishcut-only; report them.
- A draft whose `fishcut.json` this Fishcut cannot read (another version or schema, not JSON) is never written: every edit, `--out` and `capcut undo|redo` answers `conflict` (not retryable), because a write would drop that file's values. Do not delete the file to get through; report it. Whether to open the draft with the Fishcut that wrote it, or to remove the file and lose its values, is the person's call.
- An error `draft_rollback_failed` means a write in place broke off and the draft could not be put back: it may be written in part. It is not retryable. Do not retry the edit and do not touch the draft or its backup folder; report the message, which names the backup that holds the files as they were and how to put them back. (`internal` with a read-back message is different: the written draft did not match and was put back as it was.)
- A warning that names a `.<draft>.fishcut-old-*` or `.<draft>.fishcut-aside-*` folder means a write stopped half way and left what Fishcut set aside before it: the draft, or the files that write was to change, as they were. It may be the only copy; `restoreDraft` (core) puts an `aside` folder back. Never delete or move it; tell the person the path and let them decide. `capcut show`, every edit, `insert`, `undo`, `redo`, `resources`, `import`, `render` and `write` (for the folder it wrote) give this warning.
- A command that is not in `--help` does not exist yet (some effects and transitions, for example, come with later rows). Say so; do not emulate it with a nearby command.
- `capcut undo <draft>` and `capcut redo <draft>` move the draft's Fishcut history one entry and write that draft in place after a backup in the same place as an in-place edit's. `--out` and `--dry-run` are refused, `--in-place` is required unless the draft is a `fishcut-test-*` one, and the command is refused when the draft changed after Fishcut last wrote it.
- The daemon keeps each draft's Fishcut history and starts it over when the draft changed outside Fishcut; the CLI only asks. `daemon_outdated` means the running daemon is an older build that cannot do that: run its `next_command` (`stop`) and try again. Never write or delete the files under the daemon's `capcut-drafts/` folder yourself.
- Report: the draft path, the command, `changes`, the written folder, `verified: true` or the error, and any `warnings` (for example the canvas ratio label that is not rewritten). Whether the CapCut app opens the result is not checked by these commands; report the checks of 「Before handing a draft over」.
- Before rasterizing an SVG logo onto a dark background, inspect its paths for an opaque white background tile (such as a leading `<path fill="#fff">`) and check whether a wordmark SVG already includes the icon so you do not render a white box or duplicate symbol.

## Checks

`./fishcut capcut proof --ac 4` lists which rows of `docs/capcut/feature-table.md` still lack a command or a passing test. `bun test apps/cli/test/capcut-commands.test.ts` runs the command tests on synthetic drafts.
