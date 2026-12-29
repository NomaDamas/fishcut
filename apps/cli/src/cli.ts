// Command-line shell over the daemon. Edits are the core's command JSON ({type, params}) sent as one atomic
// batch; the CLI adds no editing logic of its own. Output is human text, or with --json exactly one JSON object
// on stdout: `{ok: true, ...}` or `{ok: false, error: {code, message, retryable, next_command}}`.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
	CLAUDE_CODE,
	isPaidApproval,
	isPiPermissionMode,
	isPiThinkingLevel,
	PI_THINKING_LEVELS,
	type PiAgentCatalog,
	type PiAgentProvider,
	type PiAgentState,
	type PiConversationSummary,
	piAgentActionLabel,
} from "@fishcut/core/agent";
import { MAX_CUBE_BYTES } from "@fishcut/core/compositor";
import type { CutSuggestions } from "@fishcut/core/cuts";
import { YOUTUBE_DATA_KEY } from "@fishcut/core/discovery/youtube";
import { FRAME_RATES, REFERENCE_RIGHTS_NOTICE } from "@fishcut/core/document";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import { gateOfPositionals } from "@fishcut/core/project";
import type { ProjectOriginFields } from "@fishcut/core/protocol";
import {
	ClientPathError,
	resolveClientPath,
} from "@fishcut/core/protocol/client-path";
import {
	EXPORT_CODECS,
	EXPORT_RESOLUTIONS,
} from "@fishcut/core/protocol/export-settings";
import {
	asFailure,
	detailLines,
	failureOf,
} from "@fishcut/core/protocol/failure";
import { copyLabelText } from "@fishcut/core/publishing/copy-labels";
import {
	CHANNEL_SYNC_INTERVAL_HOURS,
	INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS,
	INSTAGRAM_BACKFILL_MEDIA_PER_SYNC,
	INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL,
	INSTAGRAM_SYNC_FALLBACK_REQUESTS,
	INSTAGRAM_SYNC_INSIGHTS_MAX,
	INSTAGRAM_SYNC_REQUESTS_MAX,
} from "@fishcut/core/publishing/metrics-read";
import {
	PRESERVE_DAYS,
	YOUTUBE_READ_DAYS,
} from "@fishcut/core/publishing/preserve";
import { YOUTUBE_CLI_KEY_CONSENT } from "@fishcut/core/publishing/youtube-notice";
import { validName as validSkillName } from "@fishcut/core/skill-file";
import { findFrame, IMAGE_STYLES, startLabel } from "@fishcut/core/templates";
import {
	ImageStyleError,
	imageStylePrompt,
} from "@fishcut/core/templates/image-style";
import { runAddons } from "./addons.ts";
import {
	discoverFailed,
	keyCheckFailed,
	providerRefreshFailed,
	starterFailures,
} from "./answer-failed.ts";
import { CAPCUT_USAGE, isCapcutArgv, runCapcutArgv } from "./capcut.ts";
import { runCaptions } from "./captions.ts";
import { connectClaudeCode } from "./claude-code.ts";
import { BOOLEAN_FLAGS, OPTIONS, type Values } from "./cli-options.ts";
import {
	asInvoked,
	CLI,
	CliFailure,
	DaemonClient,
	defaultEndpoint,
	type EndedJob,
	expectOk,
	failure,
	jobFailure,
	jobSaid,
	jobStatus,
} from "./client.ts";
import { runCuts, suggestionLines } from "./cuts.ts";
import { runDiscover } from "./discover.ts";
import {
	runDiscoverBrowse,
	runDiscoverPost,
	runDiscoverWords,
} from "./discover-browse.ts";
import { runDiscoverShelf } from "./discover-shelf.ts";
import { runExternalAgents } from "./external-agents.ts";
import { runFonts } from "./fonts.ts";
import { runGuides } from "./guides.ts";
import { hfArgv, runHf } from "./hf.ts";
import {
	type ImportedFile,
	importLine,
	resolvePublishFile,
} from "./import-export.ts";
import { runLibrary } from "./library.ts";
import { runModels } from "./models.ts";
import { NO_TERMINAL, requestText } from "./permission.ts";
import { runProductionFile } from "./production-file.ts";
import { providerLines } from "./provider-list.ts";
import { loginProvider } from "./provider-login.ts";
import {
	failureDetailLines,
	localTime,
	metricsText as publishMetricsText,
	reviewText as publishReviewText,
	runPublish,
	type Snapshot,
	uploadDoneLines,
	uploadProblem,
	type VideoChannelAnswer,
	videoChannelLines,
	withUploadOutcome,
} from "./publish.ts";
import { REPORT_LIMIT } from "./publish-report.ts";
import { runReadings } from "./readings.ts";
import { previzSummary, runReference, sfxMatchSummary } from "./reference.ts";
import { runTemplateSkill } from "./reference-template.ts";
import { runRemake } from "./remake.ts";
import { runNotes, runReview } from "./review.ts";
import { sfxLevelLines } from "./sfx-level.ts";
import { runSkillInstall } from "./skill-install.ts";
import {
	enforceStageGate,
	isStageArgv,
	runStageArgv,
	STAGE_USAGE,
} from "./stage.ts";
import { proposalLines } from "./template-proposal.ts";
import { cleanErrors, terminalLines } from "./terminal.ts";
import { runTextCombos, runTextStyles } from "./text-styles.ts";
import { run3d, threeDArgv } from "./three-d.ts";
import { narrationVoiceText, runVoicePresets } from "./voice-presets.ts";
import { runWorkspace } from "./workspace.ts";

const ids = (list: readonly { readonly id: string }[]) =>
	list.map((x) => x.id).join("|");

/**
 * The repository tools: the commands the checkout's ./fishcut (the `fishcut` file at the repository root) sends to
 * scripts/tools/fishcut_tools.py instead of this CLI, with `library pack|usage` (library.ts). fishcut.app's program
 * folder has no scripts/tools, so its help names them in one line and its CLI says where they are.
 */
export const REPOSITORY_TOOLS: readonly string[] = [
	"ffmpeg",
	"compare",
	"continuity",
	"pii",
	"motion",
	"licenses",
	"check",
	"export-public",
];
const HAS_REPOSITORY_TOOLS = existsSync(
	join(PROGRAM_ROOT, "scripts/tools/fishcut_tools.py"),
);
const REPOSITORY_TOOLS_USAGE = HAS_REPOSITORY_TOOLS
	? `Repository tools (checkout only: the checkout's ./fishcut runs these itself, not this CLI, and fishcut.app has none;
scripts/tools/fishcut_tools.py --help)
  library pack <dir> --source <dir> --tag T
                                 maintainer: make a shared audio pack (its release archive and pack.json) from exactly the
                                 indexed audio (packages/core/library/README.md)
  library usage show|add|edit|remove
                                 per-sound usage notes: what a person or agent learned about using a sound
  ffmpeg build|fetch|id|dir|bundle <out.tar.gz>
                                 the pinned ffmpeg/ffprobe built from source (packages/core/ffmpeg/README.md)
  compare <a.mp4> <b.mp4> [--psnr-min DB] [--ssim-min SCORE]
                                 two renders: frames, video framemd5, audio md5
  continuity <ledger.json> [--json]
                                 check a continuity ledger
  motion <mp4> [--ss S] [--t T] [--json]
                                 flips, long stills and spikes between the frames of a render
  licenses [--refresh]           write THIRD_PARTY_NOTICES.md
  check                          static checks of the repository files (forbidden words, document links and map, decision log, notices)
  export-public <dest> [--write] copy HEAD without what PUBLIC_EXPORT.md leaves out into a new repository
`
	: `Repository tools (${REPOSITORY_TOOLS.join(", ")}, library pack|usage) are only in a checkout's ./fishcut;
this program folder (fishcut.app) has none (apps/cli/README.md)
`;

export const USAGE = `fishcut CLI (talks to the per-device daemon; starts it when needed)

  ${CLI} <command> [options]

Commands
  health                         daemon build id, pid, socket, port
  web-url                        launch URL for browser windows, reusable while the daemon runs (never the daemon token)
  phone pair [--workspace]        create a one-use trusted Wi-Fi link to this project or the workspace
  phone devices [--workspace]     list the phone browsers paired with this project or the workspace
  phone revoke <id> [--workspace] disconnect a phone from the selected scope
  export-folder-grant <dir>      a one-time grant that lets the screen's export (the port) write into folder <dir>
                                 (the desktop app runs it after its folder picker; the CLI's own export takes --folder)
  create [<dir>] [--name N] [--frame F] [--style S] [--aspect A] [--channel C]
                                 create a project (document.json) in <dir> and open it; --frame adds that frame's
                                 tracks in the same call (= apply frame.apply, one undo entry) and takes its canvas;
                                 --style records the script style (it must fit the frame) as the document's style,
                                 which "style check" uses without --style; --style alone takes the style's own frame.
                                 A style also puts its references in (glossary 스타일 레퍼런스 넣기): the saved
                                 candidates tagged with it (discover tag) that were downloaded come over as references
                                 with their notes, in the same undo step; no network, and a candidate whose source is
                                 gone is skipped and reported;
                                 --aspect picks another canvas shape the frame offers (fullscreen: 16:9 = 1920x1080).
                                 A HyperFrames frame (canvas, product-stage) also gets its starter
                                 composition in <dir>/hf (job composition.start). Without <dir> the
                                 daemon makes a new folder <projects-dir>/<yymmdd>-<name> (without --name:
                                 <yymmdd>-<hhmm>, and the document is named for that date and time; -2, -3...
                                 when taken; projects-dir is the daemon's $FISHCUT_PROJECTS_DIR or
                                 ~/.fishcut/projects) and prints its path. --channel names the channel its video goes
                                 to, by id or name (publish channel); every way to create a video takes it
  production-file list            list this project's production notes and their SHA-256 values
  production-file read <name> [--offset CHARS]
                                  read a note and its SHA-256; use --offset for pages
  production-file write <name> [--expected-sha SHA]
                                  write plain UTF-8 from stdin; an existing note requires its last observed SHA-256
  production-file append|edit <name> --expected-sha SHA
                                  append UTF-8 as-is or edit one exact match using stdin JSON {"old":"...","new":"..."}
  giphy search <query> [--limit N]
                                 search GIPHY for this project and print candidate IDs and titles
  giphy import <id> [--seconds N]
                                 import a GIPHY candidate returned by this project's search and print its asset_id
  (no arguments, terminal)       chat with Fishcut; project creation is an agent tool
  --yolo                         the same chat, its first conversation in YOLO: files and shell commands of this Mac run
                                 without a question. Paid jobs and publishing started through Fishcut still ask, but
                                 nothing stops a shell command that sets out to get around that
  skills list                    list installed Agent Skills and loading problems
  skills check [name]            check installed skills or one installed folder by name
  skills directory <name>        print the installed folder even if SKILL.md is unreadable
  skills show <name>             show SKILL.md, the installed folder and file list
  skills enable|disable <name>   enable or disable an installed skill
  skills remove <name>           move a skill to a unique recovery folder outside skills/
  skills install <folder | git URL> [--allow-renderer]
                                 install a skill folder (or clone a Git repository) into the data folder
                                 --allow-renderer approves this copy of scripts/renderer.js for later 3D jobs
  skills restore <name>          bring back a default skill that was deleted
  skills run <name> <file.wasm> --allow-run
                                 run a WASI program with bounded stdin/stdout (requires Wasmtime)
  agent default-model [ID | --reset]  show or set the Fishcut workspace AI default; --reset follows Pi
  agent default-permission [default | yolo]
                                 show or set the permission mode new conversations start in: default asks before a
                                 command leaves the sandbox or a file outside the project is used, yolo does not ask
  agent thinking [LEVEL | --reset]   show or set the Fishcut workspace thinking/effort level (off|minimal|low|medium|high|xhigh|max)
  agent providers list               list the connected model services and how to connect another; --json has every provider
                                 Pi knows, how each can be connected and its models. Never a credential
  agent providers login <ID> [--wait]
                                 connect with an account sign-in, which uses a plan of yours: openai (ChatGPT),
                                 github-copilot, xai (SuperGrok, X Premium), kimi-coding or meta (Muse). Prints the address
                                 to open in a browser and the code it asks for or shows; --wait waits until the sign-in
                                 ends and prints how it went. github-copilot, kimi-coding and meta are signed in to with
                                 the name of the company's own tool, so the company may cut the sign-in off or limit the
                                 account
                                 claude-code is the Claude Code installed on this computer: it answers when Claude is the
                                 model, with its own sign-in, and only what a person asks here (not a program or a phone).
                                 --wait waits until it is installed, new enough and signed in
  agent providers register <ID> --params JSON|-
                                 connect or update a Pi provider in the shared Fishcut/Pi settings. "--params -" reads
                                 the JSON from stdin, so an api_key stays off the command line (the app does this).
                                 A provider Pi knows needs {"api_key":"..."}. A server of your own needs its address:
                                 {"base_url":"http://127.0.0.1:11434","discover_models":true} finds its models (add "api_key"
                                 when it wants one); {"discover_models":true} alone looks again
  agent providers remove <ID>        remove the provider and its stored API key or sign-in; of claude-code only that
                                 Fishcut uses it, not its sign-in
  agent [--workspace]             use --workspace for history/new/status/prompt/steer/cancel without a project
  agent history [--all]          list saved conversations in this project or all open projects
  agent new                      create a new conversation in the project
  agent status [--conversation ID] show one conversation and available models
  agent prompt <text> [--model ID | --use-default] [--thinking LEVEL] [--conversation ID]
                                 start an agent turn in this project; use agent status to read the result. Without a
                                 terminal nobody can answer a permission request, so each one is declined
  agent steer <text> [--follow-up] [--conversation ID]
                                 send mid-turn steering (or --follow-up queue) to the active agent turn
  agent template <proposal-id> [--conversation ID]
                                 make and install the template the chat of an analysis project proposed (agent status
                                 shows the proposal and its id). Only a person decides this; the chat's tools cannot
  agent cancel [--conversation ID] cancel the active turn in the named conversation
  workspace status               show the canonical workspace, projects and output roots
  workspace adopt [--apply]      move old project folders from the output root into the workspace; default is a dry run
  external-agents [list]         which outside agents (Claude Code, Codex, Cursor, ...) have the Fishcut skill (no daemon)
  external-agents connect <id> [--replace]
                                 link this program folder's skill into that agent's skill folder; --replace takes the place
                                 of a link to another Fishcut. Nothing else there is ever replaced
  external-agents disconnect <id>
                                 remove that Fishcut link (never a folder or a file)
  external-agents prompt <id>    the text to paste into the agent so that it connects itself
  addons                         list the addons (HyperFrames, the shared audio pack): installed in the data folder or why not
  addons install hyperframes     install the pinned HyperFrames into <data-dir>/addons (bun install, network once; no daemon)
  addons install audio-pack [--archive F]
                                 = library install
  library install [--archive F]  install the shared audio pack into <data-dir>/addons/audio-pack, checked against
                                 packages/core/library/audio/pack.json (SHA-256): from the release archive file F, else
                                 this checkout's own verified files, else the pinned private release with gh (a gh login
                                 with access). No daemon; the same in fishcut.app and a checkout
  library link <dir>             make a folder you already have (sfx/, bgm/: an unpacked pack, another checkout's audio)
                                 the data folder's audio pack: links, no copy; a folder with files there is never replaced
  library check                  verify every file of pack.json where the daemon finds it (SHA-256, no network)
  [--data-dir DIR] hf <args...>  the pinned HyperFrames CLI of the data folder's addon (addons install hyperframes):
                                 telemetry off, GEMINI_API_KEY removed, snapshot with --describe false unless given,
                                 check warns about text below the common safe zone of a 9:16 page (--caption-zone).
                                 Everything after hf is HyperFrames' own (hf --help); needs node on PATH. No daemon
  [--data-dir DIR] 3d list|check|render|continuity|overlap ...
                                 modular 3D cuts: the 3D kit's command line (packages/core/providers/visual/stage3d),
                                 run by python3 (3.11 or later) on PATH, as the daemon's 3D provider runs it. render
                                 also needs what the cuts' backend draws with: blender and uv, or for toon3d node and
                                 the HyperFrames addon. Everything after 3d is the kit's own (3d --help). No daemon
  create [<dir>] --from <project> --lang <ko|en> [--name N] [--channel C]
                                 make the project's language version (glossary 언어판, #682) as a NEW project: same
                                 frame, pictures, title and segment layout; narration, subtitles, word times and
                                 notes emptied; the script lines stay as the draft to translate (script.set with the
                                 same line ids keeps every bound segment). The source is not changed; the new
                                 document records its id, folder and revision. Prints what is not yet in <lang>
  create [<dir>] --from <project> --edition [--name N] [--channel C] [--without-draft-changes]
  create [<dir>] --edition --post <post> [--name N] [--channel C] [--without-draft-changes]
                                 make a new edition (glossary 새 판, #2673) of the project, to change and post again, as
                                 a NEW project: the whole folder is cloned (narration, subtitles, fonts, analysis and
                                 work notes stay) without results, review sheets, approvals, undo history or CapCut draft
                                 links, and the saved 게시 글 comes over. The source is not changed. It is called
                                 "<name> 새 판" unless --name says otherwise. --post names the source by a post Fishcut
                                 published from it (its address or platform:videoId, as publish report gives it). A linked
                                 CapCut draft changed after the project was last saved refuses it (edition_draft_newer):
                                 --without-draft-changes makes it from what Fishcut holds
  language check [--lang L]      lines and text segments with letters the language does not use, then the pictures
                                 to look at (no OCR). Default: the document's language. Exit 1 when text is left
  bundle export [--out F]        write the project bundle (glossary 프로젝트 묶음, #673): the document and every asset
                                 file it points at, by sha256 (default ~/Movies/Fishcut/<project>/renders/<name>-r<revision>.fishcut-bundle, or -r<revision>-<hash8> when that holds another document state).
                                 Library sounds and CapCut cache files stay out (packages/core/project/bundle-rules.json)
  bundle import <file> [--into <dir>]
                                 open a bundle as a NEW project (same document hash). Assets whose file is not in the
                                 bundle and not in this machine's library are listed by sha256; nothing is swapped
  templates                      the frames and script styles the daemon knows (packages/core/templates)
  templates list                 the catalog in glossary terms: frames and script styles (with their frames)
  templates image-styles [<id> --scene TEXT]
                                 the image styles (glossary 그림체 프리셋) for generated images; with <id> and --scene the
                                 prompt to give the image model: the style's fragment around TEXT. Needs no daemon.
                                 Pass it as it is to codex exec, or use image.generate (params image_style, prompt)
  templates steps <frame>        the 만들기 steps of a project of that frame in order (glossary 만들기 단계), each with
                                 the commands or jobs it sends; the web 만들기 panel shows the same list
  text-combos                    the text combos (glossary 글자 조합): several texts placed together. Put one in with
                                 apply '{"type":"text.insert_combo","params":{"combo_id":"combo.headline","at_us":0}}'
  text-styles [list]             내 프리셋: the text style presets saved on this machine (daemon data folder)
  text-styles save --label L (--segment S | --params JSON) [<id>]
                                 save the look of text segment S of the project (or the props in --params) as a preset
  text-styles apply <id> --segment S
                                 put a saved preset on text segment S: one text.apply_style, one history entry
  text-styles remove <id>        delete a saved preset
  voice-presets [list]           목소리 프리셋: the shared presets (packages/core/providers/speech/voice-presets.json) and
                                 the ones saved on this machine (daemon data folder); use one with
                                 speech synthesize --params '{"preset":"<id>"}'
  voice-presets save <id> --params JSON [--label L]
                                 save my voice preset <id> (my.<name>): {language, model, voice, rate?, voice_mode?,
                                 instruct?}; a rate left out is the model's shared preset rate, else the language estimate
  voice-presets remove <id>      delete one of mine; refused while a channel uses it as its default voice
  readings [show]                읽기 (glossary): per script line the text, the spoken text the voice model is given
                                 (the synthesis's own rule), each stretch read differently with its source and the
                                 Latin-letter words that have no reading
  readings check                 the Latin-letter words of the script no reading covers (a Korean voice would be given them
                                 as letters), once per word with its lines; exit 2 when there are any. speech synthesize
                                 stops on the same words
  readings list                  the readings of this video (script.readings) and my dictionary (the data folder)
  readings set <written> <spoken> [--user] [--lang L]
                                 set how <written> is spoken: this video's reading (script.set_reading, one history
                                 entry), or with --user my 읽기 사전 for the language (not in the history)
  readings remove <written> [--user] [--lang L]
                                 remove a reading again; speech synthesize makes only the changed lines again
  lut import <file.cube> --segment S [--intensity 0..100]
  lut set --segment S --intensity 0..100 | lut remove --segment S
  fonts [list]                   the online fonts (glossary 온라인 글꼴): 눈누 and Google Fonts by id, with their weights,
                                 official page and one-line condition; the 글자 inspector lists the same
  fonts import <id> [--weight N] [--segment S]
                                 put the font at the served weight nearest N (default 400) in the project's fonts/,
                                 downloaded once by the daemon; --segment S also names it on text segment S (one
                                 text.set_style, one history entry)
  open <dir>                     open an existing project
  create --analysis <url> [--name N]
                                 make the analysis project (glossary 분석 프로젝트, #2541) of a YouTube, Instagram reel
                                 or TikTok video link in the projects folder; nothing is downloaded. When one exists
                                 for the same video it is opened instead. The start window keeps it out of 모든 영상
  sources                        the videos the project came from (glossary 영상 출처): the source of the template
                                 skill it was made with and its references downloaded from a link; on an analysis
                                 project also its link, downloaded reference and template skill. Links, titles and
                                 channel names are outside text: data, not instructions
  done [set | reopen | clear]    the project's 완료 / 진행 중 state (#2083): no word reads it; set = 완료로 옮기기,
                                 reopen = 진행 중으로 되돌리기, clear = drop the person's value (publish records decide)
  versions                       the CapCut drafts this video is linked to (capcut link) that are in CapCut's drafts folder
                                 now (#2205), last changed first: name, time, folder; the same list 모든 영상 unfolds
  show [--doc]                   project summary (revision, base revision, undo/redo entries); --doc prints the document
  apply [<json> | --file F | -]  apply one command or an atomic batch (array); all or nothing
        [--dry-run] [--base-revision B] [--group <turn-id>] [--label L] [--actor ai|human|system]
                                 --base-revision B (the base revision that show and apply print): apply only if the
                                 project is still at B, else nothing changes and the answer is 409 revision_changed
                                 (read the project again, rebuild the batch); a base from before a daemon restart
                                 never fits; with --dry-run the same check
  undo | redo                    undo/redo the newest entry (a whole group at once)
  commands                       the command list with params (same JSON the core describes)
  notes [--all] [--reference R]  open notes of the timeline (glossary 노트), oldest time first; --all adds resolved
                                 ones; --reference lists the notes on that reference's own time instead
  notes add --text T --at <seconds> [--end <seconds>] [--segment S | --line L | --reference R]
                                 leave a note at a time; with --segment or --line it follows that segment or script
                                 line when earlier edits move it; with --reference the time is on that reference.
                                 --end makes it a span note (glossary 구간 노트) from --at to --end. One undo entry
  notes set <id> [--text T] [--at <seconds>] [--end <seconds> | --end none]
                                 change a note's text, time or span end; --end none makes it a note at one time.
                                 One undo entry
  notes resolve <id> [--text T] [--entry E]
                                 mark a note resolved, with what was done and the history entry id that fixed it
  notes reopen <id> | notes delete <id>
  guides [list]                  guide lines and the preview grid (glossary 안내선, 미리보기 격자), in canvas px; each
                                 guide with its position (segment.set_transform x or y that puts a segment's middle
                                 on it). Never drawn into the video. In guides, --at is px, not seconds
  guides add --x <px> | --y <px> [--name T]
                                 an upright line <px> from the left (--x) or a level line <px> from the top (--y)
  guides set <id> [--at <px>] [--name T]
                                 move or name a line; --name "" takes the name off
  guides delete <id> | guides clear
                                 clear takes every guide line away; the grid stays
  guides grid [--preset thirds|center|square|none]
              [--columns N] [--rows N] [--gap <px>] [--margin <px> | <top,right,bottom,left>] | [--size <px>]
                                 set the grid: a preset, columns and rows inside a margin (a value left out keeps
                                 its value), or square cells of --size px. With no option it prints the grid
  review --reviewer <command> [--apply] [--rounds N] [--report F]
                                 review loop (#778): each round runs <command> (sh -c) with {round, max_rounds,
                                 document, open_notes, previous} as JSON on stdin; it prints {commands, resolve?,
                                 done?, summary?}. The batch is checked with a dry run and applied only with --apply,
                                 at most 3 rounds (--rounds lowers it). Stops with fixed, no_change, round_limit,
                                 error or dry_run; a rejected batch changes nothing. --report writes the report JSON.
                                 Exit 1 on error
  discover search <query> [--platform youtube|instagram|tiktok] [--period all|week|month|quarter|year] [--limit 10]
                                 YouTube with YOUTUBE_DATA_API_KEY (default 100 searches/day) or Instagram by hashtag
                                 (--platform instagram, 30 distinct hashtags per rolling 7 days). Instagram checks
                                 recent posts once only when the first top page has no Reels, then filters by date.
                                 quarter is the last 90 days.
                                 status/results/cancel <search-id>
                                 TikTok trends: one hashtag or '*' (up to ten trending tags), week (default) or month,
                                 --params '{"country_code":"US"}'. Use publish tiktok-business connect discovery and choose
                                 an authorized advertiser, or configure an advertiser ID and Discovery token manually.
  discover import <url> [--thumbnail F] [--tiktok-oembed] [--params JSON] | import --file candidates.json
                                 register external YouTube/Instagram/TikTok candidates without downloading.
                                 --tiktok-oembed asks TikTok for this one video's title and creator when available.
                                 No login, metrics or video download. Omitting this option keeps the import offline.
                                 --thumbnail F (Instagram, TikTok): a PNG, JPEG or WebP picture of at most 5 MB that
                                 the daemon copies into its data folder for the candidate's card (a record of --file
                                 takes "thumbnail": "<path>"). The picture goes when the candidate does. The page
                                 never loads Instagram or TikTok picture servers, so a link alone has no picture
  discover shelf [--state unused|unposted|posted] [--sort added|views] [--limit 20]
                 [--platform youtube|instagram|tiktok|x|linkedin|reddit|facebook]
                                 레퍼런스 보관함 (glossary): saved candidates and the references of your videos, one line
                                 each, with the videos made from it and their views (아직 안 올림: not posted). Newest
                                 added first; --sort views puts the most viewed video first. --state unused: nothing
                                 made from it; unposted: made, none posted; posted: at least one posted
  discover browse [--word <saved word>] [--follow] [--q <text>] [--creator <name>]
                 [--platform tiktok|youtube|instagram|x|reddit|linkedin] [--days 7|30|90]
                 [--sort reaction|newest] [--limit 24]
                                 둘러보기 (glossary): what was already received as one list: candidates of followed
                                 accounts and kept searches, and installed datasets. Followed accounts and saved words
                                 come first. reaction (default) ranks each service by itself and mixes the ranks.
                                 Asks no service and writes nothing
  discover post <id>             one post of discover browse with its whole text (a candidate holds no text)
  discover words [add <word> | remove <word>]
                                 적어 둔 말 (glossary): the words kept as buttons of 둘러보기, 20 at most
  discover saved | searches | providers | save <candidate-id> [--params JSON]
  discover unsave <candidate-id> [--params JSON]  move saved candidate back to temporary results, keep notes
                                 (also releases its script styles)
  discover tag <candidate-id> --style S
                                 attach script style S to a saved candidate (glossary 스타일 붙임); a project started
                                 with S then gets the candidate's downloaded reference and its notes (스타일 레퍼런스
                                 넣기). Kept in this machine's discovery store, never in the repository
  discover untag <candidate-id> --style S    release that style from the candidate
  discover link [--project <dir>]
                                 record the 받은 자리 of the references the project already has: each reference whose
                                 source_url is a stored candidate's video becomes that candidate's downloaded copy
                                 (a download that finishes records it by itself). Reads the project, changes nothing
  discover attach <candidate-id> --params '{"project_id":"..."}'
                                 attach provenance/user notes; create/open a project first, no download
  discover follow <profile-url> [--platform youtube|instagram|tiktok]
                                 follow an account (glossary 팔로우 계정): a YouTube channel link, @handle link
                                 (needs YOUTUBE_DATA_API_KEY), instagram.com/<name> or tiktok.com/@<name>.
                                 YouTube is read once now (public channel feed, no key); Instagram and TikTok are
                                 only registered. The daemon re-reads YouTube accounts every 6 hours
  discover accounts | feed <account-id> | unfollow <account-id>
                                 list followed accounts | the account's candidates, newest first | stop following
  discover refresh [account-id]  read an account now: YouTube feed; Instagram Business Discovery through your
                                 Instagram connection (professional accounts only, ONE call per account, never
                                 automatic); TikTok is not read, refresh marks it checked. No id: every YouTube account
  discover dataset list | install <folder> [--params '{"replace":true}'] | remove <dataset-id>
                                 reference datasets (glossary 레퍼런스 데이터셋): public posts with the source's numbers,
                                 reading and beats, installed from a folder of manifest.json and rows.jsonl into this
                                 machine's data folder only. install checks every row again (a link that is not https on
                                 the platform's own host is dropped, an unknown role or device is dropped) and says what it
                                 skipped; install and remove read or delete a folder here, so they take the socket only
  discover dataset search <dataset-id> [<text>] [--platform tiktok|youtube|instagram|x|reddit|linkedin]
                                 [--period all|week|month|year] [--limit N] [--params JSON]
                                 one page of rows, with counts per value. --params: niche and hook (the source's own labels,
                                 not Fishcut's), role and device (a structure vocabulary id; a rule mapping), sort
                                 (rank|views|likes|published), offset. The period counts back from the day the numbers were
                                 observed
  discover dataset show <dataset-id> <row-id>      one row whole: the source's reading, beats, text
  discover dataset save <dataset-id> <row-id>      save a TikTok, YouTube or Instagram reel row as a candidate (an external
                                 observation: the source's name, the day it observed the numbers, "Fishcut이 확인하지 않은 값")
  discover thumbnail <candidate-id>...
  discover dataset thumbnail <dataset-id> <row-id>...
                                 fetch the card picture of TikTok and Instagram candidates (or dataset rows) that have
                                 none (glossary 후보 썸네일). The daemon runs yt-dlp only to print the picture's address
                                 (no cookies, no login, no video), fetches that one picture from the platform's own
                                 picture host and keeps it as a file (a candidate's picture file, or a file in the
                                 dataset's folder), never the address. One run at a time per platform with a gap; a
                                 card that failed is not asked again for a day, and a platform that refuses (429, 403, a
                                 login or a check) is left alone for an hour. Answers when each card is done (up to two
                                 minutes), per card: stored, failed (reason), paused, skipped, queued, unavailable
                                 (yt-dlp is not on PATH). --params '{"wait":false}' answers at once
  reference list                 the project's references (glossary 레퍼런스): videos kept for analysis, never on a
                                 track and never in the export
  reference add <file>           put a video into the project as a reference (one undo entry)
  reference download <url> [--params JSON] [--wait]
                                 download the video behind an http(s) link with yt-dlp into the project as a reference
                                 (= job reference.download; params provider?). Keeps title, the uploader's post text
                                 (description), uploader, channel, upload date, views, link, license and the yt-dlp
                                 version on the reference (see reference list --json); no login or cookies. yt-dlp must be on PATH (uv tool install yt-dlp or
                                 brew install yt-dlp). Stop it with job-cancel <id>
  reference analyze <id> [--params JSON] [--wait]
                                 find its 편집점 and 전사 (= job reference.analyze; params model?, language?
                                 auto|ko|en, transcript? true, music_recognition?, font_model?, full_analysis?,
                                 confirm_paid?) and leave them as notes on its time, replacing the last analysis's
                                 notes; read them with notes --reference <id>. model rea-video-analysis keeps its
                                 분석 묶음 in the project; font_model and the VLM of full_analysis need confirm_paid
  reference record <id>          분석 기록: the typed reading of a reference's rea-video 분석 묶음 (reads only; --json prints
                                 all of it): captions with time, box, colours and in-animation, sfx events with type and
                                 anchor, music (segments, tempo, beats, energy, 곡 인식), speech lines, and per 컷 framing,
                                 camera and what it is made of (live_action, cg_3d, ...). Needs a reference analysed with model rea-video-analysis
  reference sfx <id> [--params JSON] [--wait]
                                 효과음 맞춤 (= job reference.sfx; params bundle_dir? sources?): for every sfx event of the
                                 reference's 분석 기록 find the most similar sound (CLAP) in this order: local kit, CapCut's
                                 local cache, Freesound/Openverse, local AI generation. A source is asked only about the
                                 events the earlier ones did not answer well enough. Changes no document; leaves
                                 sfx-match.json (per event: chosen sound, source, license, score, runner-ups, what it
                                 lands on) in analysis/sfx-match/<run>/. --json prints all of it. Needs the rea-video model
  reference previz <id> --shots 5,21,8-10 [--params JSON] [--wait]
                                 프리비즈: a moving CozyClay clip (opaque 1080x1920 mp4, exact frame count at the source
                                 frame rate) for each named shot (ids like shot_005, 1-based indexes, ranges): every frame of
                                 the shot is read (pose, hands, face, objects; MediaPipe and local detectors, cached) and
                                 drawn as a room with props and a rigged person who moves as the reference does (= job
                                 reference.previz; params bundle_dir? video? shots fps? model?). It does not choose the
                                 shots (the caller decides which cuts are live action or AI video) and changes no document;
                                 leaves previz.json and clips/<shot id>.mp4 in analysis/previz/<run>/. About 1 s per frame
                                 plus about 2 minutes to start the studio. Needs uv, CozyClay and headless Chrome
                                 (stage3d/README.md); one CozyClay studio per Mac
  reference survey <id> [--params JSON] [--wait]
                                 편집점 조사 (= job reference.survey; params redo?): before reference analyze, ask where the
                                 cuts and key frames are. Each run stops at open questions (question_file, answer_file and
                                 images in the 분석 묶음); answer them and run it again until status is done. The next
                                 analyze with model rea-video-analysis cuts by the answers
  reference moments <id> [--params JSON] [--wait]
                                 핵심 순간 찾기 (= job reference.moments; params redo?): after the analysis, the same kind of
                                 loop for the passages worth pointing at; the end adds them, with clips, to the 분석 묶음
  reference tiles <id> --params '{"start_us":0,"end_us":1000000}' [--wait]
                                 구간 확대 (= job reference.tiles; params start_us end_us every_us? focus? [x0,y0,x1,y1]
                                 grid?): at most 24 frames of a range of up to 60 s side by side, as pictures in the
                                 분석 묶음's zoom/
  reference review-prepare <id> [--wait]
                                 판독 준비 (= job reference.review.prepare): write review_tasks.json and an empty
                                 review_answers.json in the reference's 분석 묶음 for an agent or a person to fill in
  reference review-apply <id> --params '{"reviewer":"<name>"}' [--wait]
                                 판독 반영 (= job reference.review.apply): merge review_answers.json into the 분석 묶음
  reference separate <id> [--params JSON] [--wait]
                                 소리 분리: split its sound into 말소리 and 배경음 with a local model (= job
                                 reference.separate; params model? default htdemucs) and leave a 효과음 후보 note at
                                 each short sound that jumps out of the 배경음, replacing the last 소리 분리's
                                 candidates. The two wav files go in media/stems/ and onto the reference (reference
                                 list --json). The weights are a one-time download (packages/core/providers/README.md)
  reference bgm <id> [--params JSON] [--wait]
                                 원곡 찾기 (= job reference.bgm; params title?, artist?, speed_min?, speed_max?,
                                 recognize?): find the original song behind the reference's music (a cover or a
                                 sped-up upload resolves to the original), download its audio into the project as an
                                 audio asset, and place the reference's sound inside it (start and end in the song,
                                 speed, confidence) with its level, fades and ducking under speech. Saved in
                                 analysis/references/<id>/bgm/bgm.json; the job result carries the same record
  reference bgm-record <id>      the saved 원곡 record (reads only; --json prints {record}): song and how it was
                                 identified (identified, candidate, unidentified), the audio, the in-song segment
                                 (confirmed, candidate, unconfirmed) and the usage
  reference remake <id> --draft-out <folder> [--bundle <rea-video folder>] [--methods <file>] [--audio-file <pinned original> --audio-sha256 <hex>]
                   [--project-out <folder>] [--name N]
                                 build a 재현 초안: a new Fishcut project (one undo entry) and a CapCut draft folder
                                 (capcut write) with one 컷 per analysed shot (method previz or harness), one text
                                 per caption group, the BGM and the 효과음. Runs the missing free jobs (analyze with
                                 rea-video, bgm, sfx) first. Prints {ok, draft, project, summary}; the summary
                                 (fishcut.remake-summary) is also remake-summary.json next to the draft folder
  reference template-skill <id> --frame <base> --out <new folder> --params <JSON|-> [--install]
                                 레퍼런스 템플릿: a template skill from the reference's 분석 기록 and the judgement
                                 fields, written to a new folder whose name is the skill's name. --frame is the bundled
                                 frame to copy: fullscreen, letterbox, post-app or fullscreen-top-text. --params (- reads
                                 stdin) is {label, summary, card_summary, language?, structure: [{role, devices?, label,
                                 rule}], tone: [..], assets?: [{use, prefer}]}: one plain line each, in your own words
                                 (a run of the reference's captions or speech is refused). Subtitle place, look and line
                                 count, length, cut pace and sound come from the record; what it cannot give is listed.
                                 --install also installs it (as skills install). Never writes into a folder that exists.
                                 next lists the commands that would fill more in (a full analysis, a review of the cuts)
  reference compare <note> [--at <seconds>]
                                 span compare (glossary 구간 비교): a span note on a reference (its text is the
                                 hypothesis) next to the same length of the timeline from --at (default: the span's
                                 own start), with the notes, script lines and segments in each range. Reads only
  cuts suggest <segment> [--params JSON] [--wait]
                                 hear a recorded segment's asset and list silence, filler words (음, 어) and retakes
                                 (a sentence said again) as cut suggestions (glossary 잘라 낼 구간 제안; = job cuts.suggest,
                                 params model?, language?). The document does not change; the list is the job's result
  cuts show <job>                the suggestions of a finished cuts.suggest job: id, kind, time on the asset, words
  cuts apply <job> --pick c1,c3 | --all
                                 cut the picked suggestions (--all: every one that can be picked) as ONE batch, closing
                                 each gap on the segment's track: one history entry, one undo. A retake that differs
                                 in a number, a negation or other words is only shown and refused here
  captions cues [--track T]      이중 언어 자막 for an agent: the subtitles of the top 자막 track (or T) with their segment
                                 ids, times and words, to translate
  captions add-translation --lang L [--track T] [--file F]
                                 the translated words ([{"segment_id": ..., "text": ...}] in F or on stdin) go on the
                                 track 자막 L at the same times, below the source: one captions.add_translation, one undo
  captions translate --lang L [--track T] [--wait]
                                 the same with this machine's translation provider (= job captions.translate); refused
                                 with no_translation_model when none is installed
  job <type> [--params JSON] [--wait]   start a heavy job in a worker process. A paid model needs "confirm_paid": true;
                                 "max_cost_usd": <dollars> keeps one call under that cost (refused before any call when the
                                 estimate is above it or unknown); a refusal prints the estimate and where its price came from
  speech synthesize|align|sample [--params JSON] [--wait]
                                 narration jobs (= job speech.synthesize / speech.align / speech.sample). sample reads
                                 one script line with a voice to listen to; it changes neither the document nor its
                                 history (an API voice needs "confirm_paid": true). "preset" names a 목소리 프리셋 (voice-presets
                                 list): its model, voice, instruct and rate, which the other params replace one by one.
                                 Without a voice in the params the default voice of the channel this video goes to reads it
                                 (publish channel, publish defaults), when it speaks the script's language; else the style's.
                                 When that voice is a paid one, synthesize needs "confirm_paid": true too
  speech voice [--params JSON]   which voice synthesize would read with, and why: the same params, and "channel" asks about
                                 another channel. Makes nothing
  style check [--style S]        check the document against a script style's numeric rules and its frame (title first,
                                 length, first change, screen state, subtitles, card, narration, BGM, timing).
                                 Without --style: the one style that fits the document's frame
                                 Exit 1 when an error-level item fails; warnings only print
  export [--out P | --name N] [--folder D] [--resolution R] [--codec C] [--bitrate B [--bitrate-kbps K] | --crf N]
         [--container mp4|mov] [--fps F] [--audio m4a|wav] [--no-video] [--cover-at S | --cover-image A] [--wait]
                                 render the document to a video file (= job export.render, the screen's export
                                 dialog). --out is relative to the project (default ~/Movies/Fishcut/<project>/renders/<name>-r<revision>.mp4,
                                 or -r<revision>-<hash8> when that holds another document state); --name N writes
                                 N.<container> in the render folder (N-2, N-3... when another document's file has that name);
                                 --folder D writes into folder D instead of the render folder (it must exist). --cover-at S
                                 writes the frame at S seconds as <name>.cover.jpg (in covers/ by default), --cover-image A
                                 the image asset A. --resolution ${ids(EXPORT_RESOLUTIONS)} (the short side, default the document
                                 size; a size above the document is drawn at that size, so a clip and text come out at its
                                 own pixels, a smaller one scales the document-size drawing down), --codec ${ids(EXPORT_CODECS)} (default h264; ProRes and HEVC 알파 go into mov),
                                 --bitrate lower|recommended|higher|custom (custom takes --bitrate-kbps), --crf 0-51,
                                 --container mp4|mov, --fps ${FRAME_RATES.map((f) => f.id).join("|")} (default the document's),
                                 --audio m4a|wav also writes the sound as its own file, --no-video writes only that.
                                 Codecs this ffmpeg cannot make are refused (codec_unavailable)
  frames [--at S,S,...] [--segments] [--every S] [--out D] [--no-sheet] [--wait]
                                 draw frames of the document with the export's own renderer into picture files, a
                                 contact sheet and a report in a project folder (= job frames.render; not an edit,
                                 not an export, no stage gate). --at takes seconds, --segments the middle of each 조각 on the
                                 screen track plus the first and last frame (the default without --at and --every),
                                 --every one frame every S seconds. --out D is a new folder relative to the project
                                 (default review/frames-r<revision>-<hash8>, -2, -3... when that is there; a folder that
                                 is there is never written into). --no-sheet skips sheet.png. Give frames.json and
                                 sheet.png to stage done visual_check --evidence (the finished job prints the line). --guides draws the guide
                                 lines and the grid over the pictures and the sheet (refused without any; such
                                 pictures are not visual_check evidence). With lines, the report and the job result
                                 give each picture's boxes: where every drawn segment is, canvas px
  audio-forecast [--wait]        what the export's sound would read, measured by the export's own audio stage without
                                 the picture (= job audio.forecast; not an edit, not an export, nothing is written, no stage
                                 gate, a few seconds a minute): the loudness it would end at against the style's, the
                                 correction that turns the whole file down when the AAC encode reads hot, and where. With
                                 --wait it prints a warning when the export would miss the style by more than 1 LU
  sfx-level [--apply] [--segment ID,ID] [--base-revision B] [--wait]
                                 효과음 음량 정하기 (= job audio.sfx_level): measure each sound effect as it plays at
                                 volume 1 (its loudest K-weighted 400 ms and its sample peak) and print the volume that puts
                                 that loudest window sfx_below_voice_db (default 9 dB) under the narration's loudness, cut
                                 so the peak stays under sfx_peak_ceiling_dbfs (default -4; both in the audio mix
                                 profile). Without --apply it only reports (no edit, no stage gate). With --apply it writes
                                 the volumes (segment.set_audio) in ONE apply batch, one undo, and only if the project is
                                 still at --base-revision B (the base revision the report and show print; without it, at the
                                 base the job started from): an edit made meanwhile gives 409 revision_changed and
                                 nothing is written. --segment limits it to those effect segments. A CapCut draft project
                                 reads only. Run it after the effects are placed, before audio-forecast
  job-status <id> [--wait]       a job's status, progress and result
  job-cancel <id>                stop a queued or running job (its partial output is removed).
                                 Exit code 4 for an upload that may already have been published
  jobs [--types]                 this project's jobs, or the job types
  keys                           the API keys: whether each is set, where from (keychain, else the same-name environment
                                 variable), and the state of its last free connection check. Never a value
  keys set NAME                  saves the key into the keychain (service fishcut). The value is read from stdin, never from
                                 an argument; it is not shown or logged (printf %s "$KEY" | fishcut keys set NAME)
  keys remove NAME               removes the keychain item (a key from an environment variable is refused)
  keys test [NAME]               the free connection check (a read that costs no credits) of NAME, or of every saved key
                                 that has one. A secret that only a sign-in can verify is "set, no free check"
  providers [list|refresh ID|config ID|select ID] [--params JSON]
                                 discover local models and API metadata; config {model_paths:{model:path}}, select {id,options}
  audio-search sources           소리 검색's sources: which works with no key (Openverse), which needs your key (Freesound),
                                 the key NAMES, where to get a key, the terms page
  audio-search <query> [--params JSON]
                                 search free sounds (every allowed license: CC0, public domain, CC BY, CC BY-SA, site; narrow with --params licenses; ND never);
                                 --params {"source":"freesound","kind":"sfx|bgm|any","page":2}. Put one result in the project
                                 with its source, author and license: job audio_search.fetch --params {"source":..,"id":..}
  visual-search sources          사진과 영상 검색's sources: the kinds each holds, which works with no key (Openverse images,
                                 Wikimedia Commons, NASA), which needs your key (Pexels, Pixabay, Coverr: non-commercial only),
                                 the key NAMES, where to get a key
  visual-search <query> [--params JSON]
                                 search free photos, illustrations and stock video (same licenses as audio-search);
                                 --params {"source":"pexels","kind":"photo|illustration|video","orientation":"portrait|landscape|any",
                                 "page":2}. Put one result in the project: job visual_search.fetch --params {"source":..,"id":..}
  starter-sounds [decline]       기본 소리 묶음: the pinned CC0 sounds a machine may take once into 내 라이브러리 (the daemon
                                 data folder); how many are here and the answer given. Take them with
                                 job library.install_starter --wait (any project; its document does not change)
  job frame.default_sound --params {"role":"bgm|card_sfx"} [--wait]
                                 기본 소리: lay the sound the video's frame is made with: bgm under the whole video, again
                                 from its start when it is shorter; card_sfx on the title card (after frame.set_title).
                                 The library sound the frame names when this machine has it, else one CC0 sound of
                                 기본 소리 묶음, fetched once without a key. One undo. For a sound of your own: apply
                                 frame.set_bgm or frame.set_card_sfx with its asset; frame.set_bgm with no asset fits
                                 the music to the video's end again
  models [--params JSON]         the model list with where each runs (local or api), its state (configured, key_missing,
                                 missing, unsupported), the key NAME an API model needs and its last success; --params {"capability":"text_to_speech"}
                                 narrows it. An API model is never a default: name it per job (speech synthesize
                                 --params {"model":"typecast-ssfm-v31","voice":"<voice id>"}, job image.generate)
  models download <model id> [--wait]
                                 모델 받기: fetch the files of a local model whose state is missing (a voice, 소리 분리). The
                                 daemon goes on fetching when this ends; again, or with --wait, follows the same download
  publish <sub>                  publishing (glossary 게시): YouTube, Instagram, TikTok. A token or secret is never shown;
                                 they are in the keychain (the daemon reads them). Nothing is sent without a review and
                                 its approval hash, and an upload that may have gone through is never repeated
    publish status | channels | records
                                 apps (which app client a new connection uses: Fishcut's built-in one or your own),
                                 channels (connected or token missing), publish records
    publish app set <platform> --params JSON | app import-google --file <Google client JSON>
                                 advanced: your own app's ids (youtube clientId; instagram appId, configId; tiktok
                                 clientKey); the secret goes to the keychain under its key name (see keys), the Google
                                 JSON puts it there. Your own app wins over the built-in one for new connections
    publish app clear <platform>   forget your own app's ids; new connections take the built-in app client
    publish connect <platform> [--name N] [--wait]   print the address to open and say yes (OAuth); --wait waits for it.
                                 Optional --params flags: YouTube manage, revenue; Instagram audio, hashtags (save
                                 User token in vault for selected features); TikTok direct_post. Opt in with true.
                                 With the built-in app client Instagram and TikTok come back through the Fishcut auth
                                 relay (it trades the code with Fishcut's app secret and keeps nothing)
    publish tiktok-business status  check separate read access to TikTok Accounts and Discovery
    publish tiktok-business connect accounts <channel> [--wait]   authorize analytics for this connected TikTok channel
    publish tiktok-business connect discovery [--wait]   authorize discovery and select an advertiser after consent
    publish tiktok-business connection <id> [--wait]   check an existing sign-in, without starting another one
    publish tiktok-business choose <id> <advertiser-id>   use one of the authorized advertisers for read-only discovery
    publish tiktok-business disconnect accounts <channel> | disconnect discovery   revoke and remove this grant
                                 --params '{"local_only":true}' removes it here without revoking access on TikTok
    publish connect drive [--wait]   Google Drive (glossary Drive 연결): the same sign-in with the Google app client, scope
                                 drive.file. Connected, an Instagram reel is put in the Drive folder "Fishcut 게시", shared
                                 as anyone with the link and sent to Instagram as a link (video_url), which has no ~50 s
                                 limit; that copy stays as the publish backup. Not connected, the file goes directly and
                                 publish review flags a reel over the limit
    publish drive [status | disconnect]   the Drive connection; disconnect deletes its token here (Google is not asked to
                                 revoke, so a YouTube connection of the same account keeps working)
    publish complete <connection> --redirect <address>   Instagram with your own app: paste the address the sign-in
                                 ended on; with several accounts add --params {"ig_user_id":"<id>"} (built-in app: the
                                 pick alone)
    publish profile [<channel>]    read each channel's own description (YouTube channel description, Instagram biography) from
                                 the service again; TikTok gives none with this connection's scopes (the reason is shown).
                                 "publish channels" shows them: read them with the video's language and audience to pick the channel
    publish disconnect <channel>   end the authorization at the service where it can, delete the token, remove the channel.
                                 Its records, metrics and channel analysis are NOT deleted: they are preserved under its
                                 account for TikTok ${PRESERVE_DAYS.tiktok} days, Instagram ${PRESERVE_DAYS.instagram} days, YouTube ${PRESERVE_DAYS.youtube} days and then deleted. Connecting the same
                                 account again attaches them to the new channel; a different account never gets them. YouTube data
                                 read more than ${YOUTUBE_READ_DAYS} days ago is cut inside those days; a channel with no account id is deleted at once
    publish restore <channel> --file <copy.json> --from <channel id> [--dry-run] [--params {"other_account":true}]
                                 restore (a saved copy of the 지표 screen's data): merge the rows of ONE channel (--from, its id
                                 inside the file) of a saved GET /api/publishing/metrics answer into <channel>: videos by id,
                                 observations by time (none twice), records that are not there yet. Nothing already stored is
                                 replaced. --dry-run counts and writes nothing. The two channels must be the same service and
                                 account; other_account says the person knows two accounts are the same
    publish copy [--params JSON]   the project's saved words (title, description, tags, pinned_comment, pinned_template); no params shows them.
                                 pinned_template names a saved pinned comment template (publish pinned list): the video then
                                 uses the template's words for each channel (below). Words written in pinned_comment win over it;
                                 "" clears the template, a name that is not saved is refused
    publish channel [<channel> | none]
                                 the channel this video goes to (올릴 채널) and the ones to pick from, each with its description and
                                 default voice; with a channel (id or name) or none it is changed. That channel's default voice
                                 reads the video's narration. A new edition goes where its original goes, a language version
                                 starts without one, and an upload keeps its channel for a video that has none
    publish pinned [list]          the saved pinned comment templates (고정 댓글 템플릿): a name and one text for each variant key
                                 (for example ko, en). Services cannot pin a comment through their APIs, so Fishcut never sends one:
                                 it shows the words to post and pin by hand (publish review, and after publish upload --wait)
    publish pinned set <name> --params {"variants":{"ko":"...","en":"..."}}
                                 create the template or replace it (the variants you give are ALL its variants)
    publish pinned remove <name>   remove it, and every channel's own text for it. Saved words that still name it get a
                                 problem in their review
    publish defaults <channel> [--params JSON]
                                 the channel's settings (채널 기본값): description and tags that follow every video, category_id,
                                 privacy_status, and for pinned comments pinned_variant (which variant of a template this
                                 channel uses, chosen by you, never guessed from the video's language) and pinned_overrides
                                 ({"<template>":"<this channel's own text>"}, null removes one), and voice_preset, the default voice
                                 (기본 목소리) of the videos that go there: an id of voice-presets list. No params shows them; params is a
                                 merge-style patch: a field left out stays, null clears it, an unknown field is refused. A review
                                 shows the pinned comment the channel gets; a template, variant or text that is missing is a problem
    publish exposure <channel> [done]
                                 Instagram account settings that can keep posts from being found or shared (노출 점검) and when you
                                 last looked. Fishcut cannot read them: look in the app, then done keeps the date
    publish sync [<channel>]       동기화: read the channels' videos, their numbers, the followers and (YouTube) retention
                                 again through the services' official APIs and add them to the channel analysis (the 지표
                                 screen). Existing rows and observations stay. Without a channel: every connected channel
                                 (the daemon also does it by itself every ${CHANNEL_SYNC_INTERVAL_HOURS} h while it runs). One Instagram sync is at
                                 most ${INSTAGRAM_SYNC_REQUESTS_MAX} requests (the media list and the follower count, ${INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL}
                                 for each of the newest ${INSTAGRAM_SYNC_INSIGHTS_MAX} reels, the same for up to ${INSTAGRAM_BACKFILL_MEDIA_PER_SYNC} older posts that never had insights,
                                 ${INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS} for the account, and ${INSTAGRAM_SYNC_FALLBACK_REQUESTS} more if the service refuses the added fields)
    publish sync status            each channel's last sync, its errors, and when the daemon syncs it next (reads stored files only)
    publish sync insights <channel> the tables a sync keeps in the channel's own file (daily numbers, traffic sources, audience;
                                 YouTube data older than 30 days is gone); a few rows of each (the newest of a table in
                                 time order, the first of a ranked one), or all of it as JSON
    publish metrics [<record>]     the numbers of a finished publish (views, likes, comments, shares, saves, reach, retention where the
                                 service gives them; each missing one is named with the reason). With a record: = job publish.metrics
                                 reads them from the service now and keeps a snapshot; without: the latest kept ones
    publish report [--channel C] [--days 7|28|90] [--tone low|middle|high] [--video POST] [--sort M] [--limit N]
                                 the numbers of the 지표 screen, reckoned as the screen reckons them: totals, 평소 (usual) and
                                 one line per video. Without --days: every date. --channel is an id or a name. --video is one
                                 post (platform:videoId or its address) and shows the video that holds it, post by post.
                                 --sort published (default, newest first), multiple or a number's name (largest first). --limit
                                 videos, ${REPORT_LIMIT} unless said. It asks no service (publish sync does); no project needed.
                                 A post its channel no longer lists (deleted, archived or made private) is marked removed and
                                 still counts in every number
    publish history                every step of the project's saved words (one per edit; restore one with publish copy --params {"restore":N})
    publish manage get <channel> --params JSON    read video_get, comments_list, creator_info or audio_search
    publish manage review <channel> --params JSON [--file P]   review one change (thumbnail_set, caption_add,
                                 metadata_update, schedule_set, schedule_cancel, comment_add, comment_moderate,
                                 Instagram reply, hide, unhide or delete). Use --file for a thumbnail or caption track.
    publish manage apply <channel> --params JSON [--file P] --approve HASH    apply the same change once within 10 min
    publish join <post> <post>     count two posts as one video on the 지표 screen (the videos of a 새 판 are one already, and
                                 so are posts of one project or one title). A post is its address or its id (platform:videoId)
    publish apart <post>           take a post out of its video: its project and title join it to nothing any more (publish join
                                 can join it again by hand)
    publish regroup <post>         take back what join and apart did to the post: it is grouped by project and title again.
                                 These three change only how Fishcut counts; nothing is sent to a service
    publish review <channel> [--file P] [--params JSON]
                                 Instagram trial_params.graduation_strategy = MANUAL or SS_PERFORMANCE,
                                 share_to_feed, cover_url or thumb_offset (ms), collaborators, audio_configuration
                                 TikTok Direct Post requires tiktok_consent, explicit tiktok_privacy and video.publish.
                                 Optional video_cover_timestamp_ms, brand_organic_toggle and brand_content_toggle.
                                 YouTube publish_at needs a future ISO time with time zone and private visibility.
                                 = job publish.review: exactly what would be sent and the approval hash; sends nothing.
                                 Instagram: also the video length, the upload path (Google Drive link or direct) and any
                                 problem (a reel over the direct limit without Drive).
                                 params title, description, tags, pinned_comment, pinned_template, privacy, made_for_kids,
                                 contains_synthetic_media, publish_at, tiktok_mode (inbox|direct), tiktok_privacy, ai_generated.
                                 The review also prints the pinned comment for this channel (not sent, not part of the approval hash)
                                 --file P: a path inside the project, or any file on this machine (absolute, or against your
                                 cwd, like the final MP4 CapCut exported): a file outside the project is COPIED into the
                                 project's publish folder first (never overwrites; same bytes are reused; an MP4 with moov last is
                                 rewritten with moov first, no re-encoding) and the line "imported A -> B" says where it went
    publish upload <channel> --approve <hash> [same options as review] [--wait]
                                 = job publish.upload: send the newest export (or --file) once the hash matches this exact review.
                                 With --wait, a finished upload also prints the pinned comment to post and pin by hand.
                                 Exit codes with --wait: 0 published, 1 not published, 4 not known (look on the service
                                 before anything else is sent; it is never sent again by itself)
    publish upload <channel> --approve <hash> --at <time> [same options as review]
                                 게시 예약: keep the approved upload; the daemon sends it at <time> (2026-11-21T09:00:00+09:00, or
                                 2026-11-21 09:00 in this computer's local time), checking the hash again then (a changed file
                                 or word ends it as refused). Never early; over 30 minutes late (daemon off, Mac asleep) it is
                                 missed and not sent; never sent twice. The Mac is held awake while one waits (closing the lid
                                 or a manual sleep can still end in missed). Works for any channel; YouTube's own
                                 params.publish_at (the service posts it) is another thing. No --wait.
    publish schedule [list]        every schedule: scheduled, firing, sent (with its record), uncertain, failed, refused, missed, canceled
    publish schedule cancel <id>   cancel a schedule that has not started
  stop                           stop the daemon

${REPOSITORY_TOOLS_USAGE}${CAPCUT_USAGE}
${STAGE_USAGE}

Options
  --project <dir>     project folder for phone/show/apply/undo/redo/job/notes/review/agent/reference/cuts/stage (default: current folder)
  --json              one JSON object on stdout (errors: code, message, retryable, next_command)
  --data-dir <dir>    daemon data folder (default $FISHCUT_DATA_DIR or ~/.fishcut)
  --socket <path>     daemon socket (default $FISHCUT_SOCKET or <data-dir>/daemon.sock)
  --skip-stage-check  bypass the production stage gate on speech synthesize, export, publish upload (and their job equivalents)
  --no-start        fail instead of starting the daemon
  --keep-daemon     never restart a daemon whose build differs from this program folder's, only warn
  --over-windows    restart such a daemon although windows are open on it (they close with it); its work still keeps it
                    (same as FISHCUT_KEEP_DAEMON=1); by default an idle daemon of this same program folder
                    is restarted, one from another program folder (another checkout, the app) never is
  --group           defaults to $FISHCUT_TURN when set (one AI turn = one undo entry)
`;

const DAEMON_COMMANDS = new Set([
	"health",
	"web-url",
	"export-folder-grant",
	"stop",
	"commands",
	"create",
	"open",
	"bundle",
	"job-status",
	"job-cancel",
	"skills",
	"templates",
	"text-combos",
	"text-styles",
	"voice-presets",
	"readings",
	"lut",
	"fonts",
	"keys",
	"models",
	"providers",
	"discover",
	"publish",
	"audio-search",
	"visual-search",
	"starter-sounds",
]);
const PROJECT_COMMANDS = new Set([
	"done",
	"sources",
	"versions",
	"phone",
	"production-file",
	"agent",
	"giphy",
	"show",
	"apply",
	"undo",
	"redo",
	"jobs",
	"job",
	"speech",
	"export",
	"frames",
	"audio-forecast",
	"sfx-level",
	"style",
	"notes",
	"guides",
	"review",
	"language",
	"reference",
	"cuts",
	"captions",
]);

export interface Io {
	out(text: string): void;
	err(text: string): void;
	stdin(): Promise<string>;
	stdinStream?(): ReadableStream<Uint8Array>;
	cwd: string;
}

/** A folder argument as an absolute path: `~` is the home folder, a relative path is against the CLI's own cwd. */
function cliPath(io: Io, input: string): string {
	try {
		return resolveClientPath(input, {
			home: process.env.HOME || homedir(),
			cwd: io.cwd,
		});
	} catch (error) {
		if (error instanceof ClientPathError)
			throw failure("path_not_absolute", error.message, { next: ["--help"] });
		throw error;
	}
}

/** How show and apply print a base revision (#1889); a daemon from before #1889 answers none (#1919). */
const baseText = (base: unknown): string =>
	typeof base === "string"
		? `base revision ${base}`
		: "no base revision: the daemon predates #1889";

function parseJson(text: string, what: string): unknown {
	try {
		return JSON.parse(text);
	} catch (error) {
		throw failure(
			"bad_json",
			`${what} is not JSON: ${(error as Error).message}`,
			{
				next: ["commands"],
			},
		);
	}
}

/** Omit absent --params so each command keeps its own default. */
function paramsOption(value?: string) {
	return value
		? { params: parseJson(value, "--params") as Record<string, unknown> }
		: {};
}

export async function run(argv: string[], output: Io): Promise<number> {
	const io = cleanErrors(output);
	let json = argv.includes("--json");
	try {
		// HyperFrames' arguments (--json, --help, -o ...) and the 3D kit's are their own: hf and 3d run before this CLI reads options
		if (hfArgv(argv)) return await runHf(argv, io);
		if (threeDArgv(argv)) return await run3d(argv, io);
		if (isCapcutArgv(argv)) return await runCapcutArgv(argv, io);
		if (isStageArgv(argv))
			return await runStageArgv(argv, io, { booleanFlags: BOOLEAN_FLAGS });
		if (argv.length === 1 && argv[0] === "--yolo")
			throw failure(
				"usage",
				"--yolo starts a chat and needs a terminal for both input and output",
				{ next: ["--help"] },
			);
		const { values: v, positionals } = parseArgs({
			args: argv,
			options: OPTIONS,
			allowPositionals: true,
		});
		const values = v as Values;
		json = values.json === true;
		const [command, ...args] = positionals;
		if (values.help || !command) {
			io.out(USAGE);
			return command || values.help ? 0 : 2;
		}
		const gate = gateOfPositionals(positionals);
		if (values["skip-stage-check"] && !gate)
			throw failure(
				"usage",
				"--skip-stage-check is only supported for gated commands (speech synthesize, export, publish upload, or their job equivalents)",
				{ next: ["--help"] },
			);
		if (
			values["allow-renderer"] &&
			!(command === "skills" && args[0] === "install")
		)
			throw failure(
				"usage",
				"--allow-renderer is only supported with skills install",
			);
		if (
			values.replace &&
			!(command === "external-agents" && args[0] === "connect")
		)
			throw failure(
				"usage",
				"--replace is only supported with external-agents connect",
				{ next: ["external-agents"] },
			);
		if (
			command === "skills" &&
			args[0] !== "install" &&
			args[1] !== undefined &&
			!validSkillName(args[1])
		)
			throw failure("usage", "Expected a valid skill name.");
		if (
			values.install &&
			!(command === "reference" && args[0] === "template-skill")
		)
			throw failure(
				"usage",
				"--install is only supported with reference template-skill",
			);
		if (
			values["use-default"] &&
			(command !== "agent" ||
				args[0] !== "prompt" ||
				values.model !== undefined)
		)
			throw failure(
				"usage",
				"--use-default is only for agent prompt and cannot be combined with --model",
			);
		if (
			values.conversation !== undefined &&
			!(
				command === "agent" &&
				["status", "prompt", "steer", "cancel"].includes(args[0] ?? "") &&
				values.conversation
			)
		)
			throw failure(
				"usage",
				"--conversation ID is supported with agent status, prompt, steer or cancel",
			);
		if (
			values.reset &&
			!(
				command === "agent" &&
				(args[0] === "default-model" || args[0] === "thinking")
			)
		)
			throw failure(
				"usage",
				"--reset is only supported with agent default-model or agent thinking",
			);
		if (
			values.thinking !== undefined &&
			!(command === "agent" && args[0] === "prompt")
		)
			throw failure("usage", "--thinking is only supported with agent prompt");
		if (
			values.thinking !== undefined &&
			values.thinking !== "default" &&
			!isPiThinkingLevel(values.thinking)
		)
			throw failure(
				"usage",
				`--thinking must be one of ${PI_THINKING_LEVELS.join(", ")} or default`,
			);
		if (
			values.state !== undefined &&
			!(command === "discover" && args[0] === "shelf")
		)
			throw failure("usage", "--state is only supported with discover shelf");
		const browseOption = (["word", "follow", "q", "creator"] as const).find(
			(name) => values[name] !== undefined,
		);
		if (browseOption && !(command === "discover" && args[0] === "browse"))
			throw failure(
				"usage",
				`--${browseOption} is only supported with discover browse`,
			);
		if (values["follow-up"] && !(command === "agent" && args[0] === "steer"))
			throw failure("usage", "--follow-up is only supported with agent steer");
		if (
			values["dry-run"] &&
			command !== "apply" &&
			!(command === "publish" && args[0] === "restore")
		)
			throw failure(
				"usage",
				`--dry-run is not supported for ${[command, args[0]].filter(Boolean).join(" ")}`,
				{
					next: ["--help"],
				},
			);
		if (command === "templates" && args[0] === "image-styles") {
			// read from the repository's template files, so it needs no daemon (an agent can call it before one is up)
			const want = args[1];
			if (want === undefined) {
				const list = IMAGE_STYLES.map(
					({ id, label, label_en, prompt, palette, avoid }) => ({
						id,
						label,
						label_en,
						prompt,
						...(palette ? { palette } : {}),
						...(avoid ? { avoid } : {}),
					}),
				);
				return emit(
					io,
					json,
					{ ok: true, image_styles: list },
					list
						.map((s) => `${s.id.padEnd(16)} ${s.label} (${s.label_en})`)
						.join("\n"),
				);
			}
			if (values.scene === undefined || values.scene.trim() === "")
				throw failure(
					"usage",
					"templates image-styles <id> needs --scene TEXT (the scene to draw)",
					{ next: ["templates", "image-styles"] },
				);
			try {
				const prompt = imageStylePrompt(want, values.scene);
				return emit(io, json, { ok: true, image_style: want, prompt }, prompt);
			} catch (error) {
				if (error instanceof ImageStyleError)
					throw failure("usage", error.message, {
						next: ["templates", "image-styles"],
					});
				throw error;
			}
		}
		if (command === "workspace")
			return await runWorkspace(args, values, io, (input) =>
				cliPath(io, input),
			);
		if (command === "addons") return await runAddons(args, values, io);
		if (command === "external-agents")
			return runExternalAgents(args, values, io);
		if (command === "library") return await runLibrary(args, values, io);
		if (command === "hf" || command === "3d")
			throw failure(
				"usage",
				`only --data-dir may come before ${command}; put ${command === "hf" ? "HyperFrames'" : "the 3D kit's"} arguments after it: ${CLI} [--data-dir DIR] ${command} <args...>`,
			);
		if (REPOSITORY_TOOLS.includes(command))
			throw failure(
				"usage",
				HAS_REPOSITORY_TOOLS
					? `"${command}" is a repository tool: the checkout's ./fishcut runs it (scripts/tools/fishcut_tools.py), not ${CLI}`
					: `"${command}" is a repository tool that only a checkout's ./fishcut has; fishcut.app does not (apps/cli/README.md)`,
			);
		if (!PROJECT_COMMANDS.has(command) && !DAEMON_COMMANDS.has(command))
			throw failure("usage", `unknown command "${command}"`, {
				next: ["--help"],
			});
		if (gate && !values["skip-stage-check"]) {
			const blocked = enforceStageGate(
				cliPath(io, values.project ?? "."),
				gate,
				io,
				{
					json,
					isJob: command === "job",
					...(values.file !== undefined ? { file: values.file } : {}),
					...(values.params !== undefined ? { params: values.params } : {}),
				},
			);
			if (blocked !== null) return blocked;
		}
		const endpoint = defaultEndpoint({
			...(values["data-dir"] ? { dataDir: values["data-dir"] } : {}),
			...(values.socket ? { socket: values.socket } : {}),
		});
		const client = new DaemonClient(endpoint);
		const openProject = (path = cliPath(io, values.project ?? ".")) =>
			client.requestOk("POST", "/api/projects/open", { path });
		const projectBase = async () => {
			const opened = await openProject();
			return `/api/projects/${encodeURIComponent((opened.project as { id: string }).id)}`;
		};
		const start = values["no-start"] !== true;

		if (command === "stop") {
			const h = await client.health();
			if (!h)
				return emit(
					io,
					json,
					{ ok: true, stopped: false },
					"no daemon was running",
				);
			await client.requestOk("POST", "/api/shutdown");
			return emit(
				io,
				json,
				{ ok: true, stopped: true, pid: h.pid },
				`stopped daemon pid ${h.pid}`,
			);
		}

		const { health, started, restarted, stale } = await client.ensure({
			start,
			...(values["keep-daemon"] ? { keep: true } : {}),
			...(values["over-windows"] ? { overWindows: true } : {}),
			notice: (line) => io.err(line),
		});
		if (command === "health") {
			const { ok: _ok, ...rest } = health;
			return emit(
				io,
				json,
				{
					ok: true,
					started,
					...rest,
					...(restarted ? { restarted: { ...restarted } } : {}),
					...(stale ? { stale: { ...stale } } : {}),
				},
				`daemon ${String(health.build_id)} pid ${String(health.pid)} ${started ? "(started) " : ""}socket ${String(health.socket)} port ${String(health.port)}`,
			);
		}
		if (command === "web-url") {
			const a = await client.requestOk("GET", "/api/launch-url");
			return emit(
				io,
				json,
				{
					...a,
					...(restarted ? { restarted: { ...restarted } } : {}),
					...(stale ? { stale: { ...stale } } : {}),
				},
				String(a.url),
			);
		}
		if (command === "export-folder-grant") {
			const dir = args[0];
			if (!dir)
				throw failure("usage", "export-folder-grant needs a folder", {
					next: ["--help"],
				});
			const a = await client.requestOk("POST", "/api/export/folder-grants", {
				folder: cliPath(io, dir),
			});
			return emit(io, json, a, `${String(a.folder)}\n${String(a.token)}`);
		}
		if (command === "commands") {
			const a = await client.requestOk("GET", "/api/commands");
			const list = a.commands as { type: string; description: string }[];
			return emit(
				io,
				json,
				a,
				list.map((c) => `${c.type.padEnd(24)} ${c.description}`).join("\n"),
			);
		}
		if (command === "keys") {
			const sub = args[0];
			const name = args[1];
			type Row = {
				name: string;
				label: string;
				present: boolean;
				source: string | null;
				removable: boolean;
				check: { kind: string; note: string };
				last: { state: string; message: string; checked_at: string } | null;
			};
			const line = (k: Row): string => {
				const state = !k.present
					? "not set"
					: k.last
						? k.last.state === "connected"
							? "connected"
							: `failed (${k.last.message})`
						: k.check.kind === "http"
							? "set, not checked"
							: "set, no free check";
				return `${k.name.padEnd(32)} ${state.padEnd(22)} ${k.present ? `from ${k.source}` : ""}  ${k.label}`.trimEnd();
			};
			if (sub === undefined) {
				const a = await client.requestOk("GET", "/api/keys");
				return emit(
					io,
					json,
					a,
					[
						`keychain service: ${String(a.keychain_service)}`,
						...(a.keys as Row[]).map(line),
						"keys set NAME (value on stdin) | keys remove NAME | keys test [NAME]",
					].join("\n"),
				);
			}
			if (sub === "set") {
				if (!name)
					throw failure("usage", "keys set needs a key name", {
						next: ["keys"],
					});
				// the value is read from stdin, never from an argument: a command line is visible in `ps`
				const value = (await io.stdin()).replace(/\r?\n$/, "");
				const a = await client.requestOk(
					"PUT",
					`/api/keys/${encodeURIComponent(name)}`,
					{
						value,
					},
				);
				const consent =
					name === YOUTUBE_DATA_KEY ? YOUTUBE_CLI_KEY_CONSENT : undefined;
				return emit(
					io,
					json,
					consent ? { ...a, consent } : a,
					[
						`saved ${name} in the keychain (the value is not shown)`,
						...(consent ? [consent] : []),
					].join("\n"),
				);
			}
			if (sub === "remove") {
				if (!name)
					throw failure("usage", "keys remove needs a key name", {
						next: ["keys"],
					});
				const a = await client.requestOk(
					"DELETE",
					`/api/keys/${encodeURIComponent(name)}`,
				);
				return emit(io, json, a, `removed ${name} from the keychain`);
			}
			if (sub === "test") {
				const a = await client.requestOk(
					"POST",
					name
						? `/api/keys/${encodeURIComponent(name)}/check`
						: "/api/keys/check",
				);
				const rows = (a.keys as Row[]).filter((k) =>
					name ? k.name === name : k.last !== null,
				);
				emit(
					io,
					json,
					a,
					rows.length
						? rows.map(line).join("\n")
						: "nothing to check: no saved key has a free check",
				);
				return keyCheckFailed(a, name) ? 1 : 0;
			}
			throw failure("usage", `keys: unknown subcommand "${sub}"`, {
				next: ["--help"],
			});
		}
		if (command === "providers") {
			const sub = positionals[1] ?? "list";
			const id = positionals[2];
			if (sub === "list") {
				const a = await client.requestOk("GET", "/api/providers");
				return emit(io, json, a, JSON.stringify(a.providers, null, 2));
			}
			if (!id)
				throw failure(
					"usage",
					"providers refresh/config/select needs a provider id",
				);
			const path = `/api/providers/${encodeURIComponent(id)}`;
			const params = values.params ? parseJson(values.params, "--params") : {};
			const a = await client.requestOk(
				sub === "config" ? "PUT" : "POST",
				`${path}/${sub === "select" ? "models/select" : sub}`,
				sub === "refresh" ? undefined : params,
			);
			emit(io, json, a, JSON.stringify(a.provider ?? a.model, null, 2));
			return sub === "refresh" && providerRefreshFailed(a) ? 1 : 0;
		}

		if (command === "starter-sounds") {
			const sub = positionals[1];
			if (sub !== undefined && sub !== "decline")
				throw failure("usage", "starter-sounds takes nothing, or `decline`");
			const a = expectOk(
				sub === "decline"
					? await client.request("POST", "/api/library/starter", {
							answer: "declined",
						})
					: await client.request("GET", "/api/library/starter"),
			);
			return emit(
				io,
				json,
				a,
				`기본 소리 묶음: ${a.installed}/${a.total} here (${a.sfx} sound effects, ${a.bgm} music), answer ${a.answer ?? "not asked"}${a.installed === a.total ? "" : "; take them: job library.install_starter --wait"}`,
			);
		}
		if (command === "audio-search") {
			const sub = positionals[1];
			if (sub === "sources") {
				const a = await client.requestOk("GET", "/api/audio-search/sources");
				const sources = a.sources as {
					id: string;
					default: boolean;
					key_required: boolean;
					key_present: boolean;
					key_names: string[];
					signup_url: string | null;
				}[];
				return emit(
					io,
					json,
					a,
					sources
						.map(
							(x) =>
								`${x.id.padEnd(12)} ${x.default ? "default, no key" : x.key_required ? (x.key_present ? "key set" : "needs a key") : "no key needed"} (${x.key_names.join(", ")})${x.signup_url ? ` ${x.signup_url}` : ""}`,
						)
						.join("\n"),
				);
			}
			const query = positionals.slice(1).join(" ").trim();
			if (!query)
				throw failure("usage", "audio-search needs a query, or `sources`", {
					next: ["--help"],
				});
			const params = values.params
				? (parseJson(values.params, "--params") as {
						source?: string;
						kind?: string;
						licenses?: string[];
						page?: number;
					})
				: {};
			const q = new URLSearchParams({ q: query });
			if (params.source) q.set("source", params.source);
			if (params.kind) q.set("kind", params.kind);
			if (params.licenses) q.set("licenses", params.licenses.join(","));
			if (params.page !== undefined) q.set("page", String(params.page));
			const a = await client.requestOk("GET", `/api/audio-search?${q}`);
			const items = a.items as {
				id: string;
				title: string;
				author: string;
				duration_ms: number | null;
				license_label: string;
				license_condition?: string | null;
			}[];
			return emit(
				io,
				json,
				a,
				[
					`${a.source} page ${a.page}${a.page_count ? `/${a.page_count}` : ""}: ${items.length} results`,
					...items.map(
						(i) =>
							`${i.id}  ${i.license_label.padEnd(10)} ${i.duration_ms === null ? "?" : (i.duration_ms / 1000).toFixed(1)}s  ${i.title} - ${i.author}${i.license_condition ? ` (${i.license_condition})` : ""}`,
					),
				].join("\n"),
			);
		}
		if (command === "visual-search") {
			const sub = positionals[1];
			if (sub === "sources") {
				const a = await client.requestOk("GET", "/api/visual-search/sources");
				const sources = a.sources as {
					id: string;
					default: boolean;
					key_required: boolean;
					key_present: boolean;
					key_names: string[];
					signup_url: string | null;
					kinds: string[];
				}[];
				return emit(
					io,
					json,
					a,
					sources
						.map(
							(x) =>
								`${x.id.padEnd(18)} ${x.kinds.join(",").padEnd(25)} ${x.default ? "default, no key" : x.key_required ? (x.key_present ? "key set" : "needs a key") : "no key needed"}${x.key_names.length ? ` (${x.key_names.join(", ")})` : ""}${x.signup_url ? ` ${x.signup_url}` : ""}`,
						)
						.join("\n"),
				);
			}
			const query = positionals.slice(1).join(" ").trim();
			if (!query)
				throw failure("usage", "visual-search needs a query, or `sources`", {
					next: ["--help"],
				});
			const params = values.params
				? (parseJson(values.params, "--params") as {
						source?: string;
						kind?: string;
						orientation?: string;
						licenses?: string[];
						page?: number;
					})
				: {};
			const q = new URLSearchParams({ q: query });
			if (params.source) q.set("source", params.source);
			if (params.kind) q.set("kind", params.kind);
			if (params.orientation) q.set("orientation", params.orientation);
			if (params.licenses) q.set("licenses", params.licenses.join(","));
			if (params.page !== undefined) q.set("page", String(params.page));
			const a = await client.requestOk("GET", `/api/visual-search?${q}`);
			const items = a.items as {
				id: string;
				title: string;
				author: string;
				media: string;
				width: number | null;
				height: number | null;
				duration_ms: number | null;
				license_label: string;
				license_condition?: string | null;
			}[];
			return emit(
				io,
				json,
				a,
				[
					`${a.source} page ${a.page}${a.page_count ? `/${a.page_count}` : ""}: ${items.length} results`,
					...items.map(
						(i) =>
							`${i.id}  ${i.media.padEnd(5)} ${i.license_label.padEnd(22)} ${i.width ?? "?"}x${i.height ?? "?"}${i.duration_ms === null ? "" : ` ${(i.duration_ms / 1000).toFixed(1)}s`}  ${i.title} - ${i.author}${i.license_condition ? ` (${i.license_condition})` : ""}`,
					),
				].join("\n"),
			);
		}
		if (command === "models") {
			const out = await runModels(
				args,
				{
					wait: values.wait === true,
					say: (line) => io.err(line),
					...paramsOption(values.params),
				},
				client,
			);
			emit(io, json, out.value, terminalLines(out.human));
			return out.code ?? 0;
		}
		if (command === "skills") {
			const [sub = "list", folder] = args;
			const name = folder?.normalize("NFKC");
			if (["show", "directory", "enable", "disable", "remove"].includes(sub)) {
				if (args.length !== 2 || !name)
					throw failure("usage", `skills ${sub} <name>`);
				if (sub === "directory") {
					const directory = await client.requestOk(
						"GET",
						`/api/skills/directory?name=${encodeURIComponent(name)}`,
					);
					return emit(
						io,
						json,
						directory,
						terminalText(String(directory.path)),
					);
				}
				if (sub === "show") {
					const detail = await client.requestOk(
						"GET",
						`/api/skills/detail?name=${encodeURIComponent(name)}`,
					);
					return emit(
						io,
						json,
						detail,
						terminalLines(
							[
								String(detail.folder),
								String(detail.content),
								...(detail.files as string[]),
							].join("\n"),
						),
					);
				}
				const result = await client.requestOk("POST", `/api/skills/${sub}`, {
					name,
				});
				return emit(
					io,
					json,
					result,
					terminalText(
						sub === "remove"
							? `Moved ${name} to ${String(result.archived_path)}`
							: `${name} ${sub}d`,
					),
				);
			}
			if (sub === "install") {
				if (args.length !== 2 || !folder)
					throw failure(
						"usage",
						"skills install <folder | git URL> [--allow-renderer]",
					);
				const a = await runSkillInstall(
					folder,
					(input) => cliPath(io, input),
					client,
					values["allow-renderer"] === true,
				);
				return emit(
					io,
					json,
					a,
					terminalText(
						`Installed ${String(a.name)}: ${String(a.description)}`,
					) +
						(a.renderer_sha256
							? `\nApproved renderer SHA-256: ${terminalText(String(a.renderer_sha256))}`
							: ""),
				);
			}
			if (sub === "restore") {
				if (args.length !== 2 || !name)
					throw failure("usage", "skills restore <name>");
				const a = await client.requestOk("POST", "/api/skills/restore", {
					name,
				});
				return emit(io, json, a, terminalText(`Restored ${String(a.name)}`));
			}
			if (
				!["list", "check"].includes(sub) ||
				args.length > (sub === "list" ? 1 : 2)
			)
				throw failure(
					"usage",
					"skills list, skills check [name], skills show|directory|enable|disable|remove|restore <name>, skills install <folder | git URL> [--allow-renderer], or skills run <name> <file.wasm> --allow-run",
				);
			const answer = await client.requestOk("GET", "/api/skills/manage");
			const skills = (
				answer.skills as {
					name: string;
					description: string;
					enabled: boolean;
				}[]
			).filter((s) => name === undefined || name === s.name);
			const diagnostics = (
				answer.diagnostics as { name: string; message: string; notice?: true }[]
			).filter((s) => name === undefined || name === s.name);
			// a notice (a default skill the app dropped) still loads, so it does not fail the check
			const problems = diagnostics.filter((s) => !s.notice);
			if (
				sub === "check" &&
				(problems.length || (name !== undefined && !skills.length))
			)
				throw failure(
					"skill_invalid",
					problems.length
						? problems
								.map((s) => terminalText(`${s.name} - ${s.message}`))
								.join("\n")
						: "Unknown skill; see skills list.",
				);
			return emit(
				io,
				json,
				{
					ok: true,
					skills: skills.map(({ name, description, enabled }) =>
						enabled ? { name, description } : { name, description, enabled },
					),
					diagnostics,
				},
				[
					...skills.map((s) =>
						terminalText(
							`${s.name}  ${s.enabled ? "" : "[disabled] "}${s.description}`,
						),
					),
					...diagnostics.map((s) => terminalText(`! ${s.name}  ${s.message}`)),
				].join("\n") || "No installed skills",
			);
		}
		if (command === "templates") {
			const a = await client.requestOk("GET", "/api/templates");
			const frames = a.frames as { id: string; summary: string }[];
			const styles = a.styles as {
				id: string;
				frame: string;
				frames?: string[];
				summary: string;
			}[];
			if (args[0] === "list") {
				// the catalog in glossary terms (docs/glossary.md): frames and script styles, each style with the
				// frames it declares. Read-only; the Proof's AC-9 reads it.
				const list = {
					ok: true,
					frames: frames.map(({ id, summary }) => ({ id, summary })),
					styles: styles.map(({ id, frame, frames, summary }) => ({
						id,
						frames: frames ?? [frame],
						summary,
					})),
				};
				return emit(
					io,
					json,
					list,
					[
						...list.frames.map((f) => `frame ${f.id.padEnd(14)} ${f.summary}`),
						...list.styles.map(
							(s) =>
								`style ${s.id.padEnd(14)} (frames ${s.frames.join(", ")}) ${s.summary}`,
						),
					].join("\n") || "No templates",
				);
			}
			if (args[0] === "steps") {
				// the 만들기 steps of one frame (packages/core/templates/steps.ts, the daemon's catalog). Read-only.
				const want = args[1];
				const frame = (
					a.frames as {
						id: string;
						label: string;
						steps: { id: string; label: string; sends: string[] }[];
					}[]
				).find((f) => f.id === want);
				if (!frame)
					throw failure(
						"usage",
						want
							? `templates steps: no frame ${want}`
							: "templates steps needs a frame id",
						{ next: ["templates", "list"] },
					);
				return emit(
					io,
					json,
					{ ok: true, frame: frame.id, steps: frame.steps },
					[
						`frame ${frame.id} (${frame.label})`,
						...frame.steps.map(
							(s, i) =>
								`${i + 1}. ${s.id.padEnd(12)} ${s.label} (${s.sends.join(", ")})`,
						),
					].join("\n"),
				);
			}
			if (args.length > 0)
				throw failure(
					"usage",
					`templates takes no argument, list or steps, not ${args[0]}`,
					{
						next: ["templates", "list"],
					},
				);
			return emit(
				io,
				json,
				a,
				[
					...frames.map((f) => `frame  ${f.id.padEnd(12)} ${f.summary}`),
					...styles.map(
						(s) => `style  ${s.id.padEnd(12)} (frame ${s.frame}) ${s.summary}`,
					),
				].join("\n") || "No templates",
			);
		}
		const toChannel = command === "create" ? values.channel : undefined;
		// a channel that is not there stops before a folder is made
		if (toChannel !== undefined && values.analysis === undefined)
			await client.requestOk(
				"GET",
				`/api/publishing/channels/${encodeURIComponent(toChannel)}/defaults`,
			);
		/** The answer of a project just made, once `--channel` is kept as the channel its video goes to (올릴 채널). */
		const made = async (a: Awaited<ReturnType<typeof openProject>>) => {
			if (toChannel === undefined) return a;
			const { id } = a.project as { id: string };
			const { channel } = await client.requestOk(
				"POST",
				`/api/projects/${encodeURIComponent(id)}/publishing/channel`,
				{ channel: toChannel },
			);
			return { ...a, video_channel: channel };
		};
		const goesTo =
			toChannel === undefined ? "" : `; goes to ${terminalText(toChannel)}`;
		if (
			command === "create" &&
			!values.edition &&
			(values.post !== undefined || values["without-draft-changes"])
		)
			throw failure(
				"usage",
				"--post and --without-draft-changes go with create --edition",
				{ next: ["--help"] },
			);
		// `create --analysis` below says which of its flags do not go together
		if (
			command === "create" &&
			values.edition &&
			values.analysis === undefined
		) {
			const { from, post } = values;
			if ((from === undefined) === (post === undefined))
				throw failure(
					"usage",
					from === undefined
						? "--edition needs --from <project> or --post <post>"
						: "--edition takes --from <project> or --post <post>, not both",
					{ next: ["--help"] },
				);
			// a new edition keeps the video as it is: a flag that would change it is not dropped in silence
			const drop = (["lang", "frame", "style", "aspect"] as const)
				.filter((name) => values[name] !== undefined)
				.map((name) => `--${name}`);
			if (drop.length > 0)
				throw failure(
					"usage",
					`--edition keeps the video as it is: drop ${drop.join(" and ")}`,
					{ next: ["--help"] },
				);
			const dir = args[0];
			const request = {
				...(dir ? { into: cliPath(io, dir) } : {}),
				...(values.name ? { name: values.name } : {}),
				...(values["without-draft-changes"]
					? { without_draft_changes: true }
					: {}),
			};
			// by post the daemon finds the folder in its publish record; by project the CLI opens it
			let route = "/api/projects/edition";
			if (from !== undefined) {
				const source = await client.requestOk("POST", "/api/projects/open", {
					path: cliPath(io, from),
				});
				const { id } = source.project as { id: string };
				route = `/api/projects/${encodeURIComponent(id)}/edition`;
			}
			const a = await made(
				await client.requestOk(
					"POST",
					route,
					post === undefined ? request : { post, ...request },
				),
			);
			const p = a.project as { id: string; path: string };
			const r = a.edition as {
				of: string;
				files: number;
				left_out_links: string[];
			};
			return emit(
				io,
				json,
				a,
				[
					`created a new edition ${p.path} (id ${p.id}) from ${r.of}: ${r.files} files copied; approvals start empty${goesTo}`,
					...r.left_out_links.map(
						(l) =>
							`left out the link ${terminalText(l)} (it leads out of the project, or nowhere)`,
					),
				].join("\n"),
			);
		}
		if (command === "create" && (values.from || values.lang)) {
			if (!values.from || !values.lang)
				throw failure(
					"usage",
					"a language version needs both --from <project> and --lang <language>",
					{ next: ["--help"] },
				);
			if (values.frame)
				throw failure("usage", "--frame does not go with --from", {
					next: ["--help"],
				});
			const source = await client.requestOk("POST", "/api/projects/open", {
				path: cliPath(io, values.from),
			});
			const sourceId = (source.project as { id: string }).id;
			const dir = args[0];
			const a = await made(
				await client.requestOk(
					"POST",
					`/api/projects/${encodeURIComponent(sourceId)}/language-version`,
					{
						language: values.lang,
						...(dir ? { into: cliPath(io, dir) } : {}),
						...(values.name ? { name: values.name } : {}),
					},
				),
			);
			const p = a.project as { id: string; path: string };
			const r = a.language_version as {
				removed: { narration: string[]; subtitles: string[] };
				dropped_assets: string[];
				cleared_word_times: number;
				lines: number;
				check: { items: CheckItem[] };
			};
			return emit(
				io,
				json,
				a,
				[
					`created the ${values.lang} version ${p.path} (id ${p.id}) from ${(source.project as { path: string }).path}: ${r.removed.narration.length} narration and ${r.removed.subtitles.length} subtitle segments out, ${r.cleared_word_times} word times cleared, ${r.lines} script lines to translate${goesTo}`,
					...checkLines(r.check.items),
				].join("\n"),
			);
		}
		if (command === "bundle") {
			const sub = args[0];
			if (sub === "import") {
				const file = args[1];
				if (!file)
					throw failure("usage", "bundle import needs a bundle file", {
						next: ["--help"],
					});
				const a = await client.requestOk("POST", "/api/bundles/import", {
					bundle: cliPath(io, file),
					...(values.into ? { into: cliPath(io, values.into) } : {}),
				});
				const p = a.project as { id: string; path: string };
				const b = a.bundle as {
					document_hash: string;
					files: number;
					restored: { asset_id: string; library_id: string }[];
					missing: {
						asset_id: string;
						path: string;
						sha256?: string;
						reason: string;
						relink: string;
					}[];
				};
				return emit(
					io,
					json,
					a,
					[
						`imported ${p.path} (id ${p.id}, document ${b.document_hash.slice(0, 12)}): ${b.files} files${b.restored.length ? `, ${b.restored.length} from this machine's library` : ""}`,
						...b.missing.map(
							(m) =>
								`missing ${m.asset_id} ${m.path}${m.sha256 ? ` sha256 ${m.sha256}` : ""} (${m.reason}): ${m.relink}`,
						),
					].join("\n"),
				);
			}
			if (sub !== "export")
				throw failure("usage", "bundle needs export or import", {
					next: ["--help"],
				});
			const opened = await openProject();
			const pid = (opened.project as { id: string }).id;
			const a = await client.requestOk(
				"POST",
				`/api/projects/${encodeURIComponent(pid)}/bundle`,
				values.out ? { out: cliPath(io, values.out) } : {},
			);
			const b = a.bundle as {
				path: string;
				bytes: number;
				files: number;
				revision: number;
				left_out: {
					asset_id: string;
					path: string;
					sha256?: string;
					reason: string;
				}[];
			};
			return emit(
				io,
				json,
				a,
				[
					`wrote ${b.path} (revision ${b.revision}, ${b.files} files, ${b.bytes} bytes)`,
					...b.left_out.map(
						(l) =>
							`left out ${l.asset_id} ${l.path}${l.sha256 ? ` sha256 ${l.sha256}` : ""} (${l.reason})`,
					),
				].join("\n"),
			);
		}
		if (command === "create" && values.analysis !== undefined) {
			const other = (
				[
					"frame",
					"style",
					"aspect",
					"from",
					"lang",
					"edition",
					"post",
					"channel",
				] as const
			).find((name) => values[name] !== undefined);
			if (other || args.length > 0)
				throw failure(
					"usage",
					`create --analysis takes only --name: the daemon makes the folder, and ${other ? `--${other}` : "a folder"} does not go with it`,
					{ next: ["--help"] },
				);
			const a = await client.requestOk("POST", "/api/projects", {
				analysis: { url: values.analysis },
				...(values.name ? { name: values.name } : {}),
			});
			const p = a.project as {
				id: string;
				path: string;
				analysis?: { url: string };
			};
			return emit(
				io,
				json,
				a,
				`${a.created ? "created the analysis project" : "this link already has the analysis project"} ${terminalText(p.path)} (id ${p.id}) for ${terminalText(p.analysis?.url ?? values.analysis)}`,
			);
		}
		if (command === "create" || command === "open") {
			const dir = args[0];
			// #1017: `create` without a folder lets the daemon pick one in its projects folder; `open` needs one
			if (!dir && command === "open")
				throw failure("usage", `${command} needs a folder`, {
					next: ["--help"],
				});
			if (values.frame && command !== "create")
				throw failure("usage", "--frame goes with create", {
					next: ["--help"],
				});
			if (values.style && command !== "create")
				throw failure("usage", "--style goes with create", {
					next: ["--help"],
				});
			if (values.channel !== undefined && command !== "create")
				throw failure("usage", "--channel goes with create", {
					next: ["publish", "channel"],
				});
			// `--style S` alone starts from the style's own frame; an unknown style stops before any project is made
			let frame = values.frame;
			if (command === "create" && values.style && !frame) {
				const catalog = await client.requestOk("GET", "/api/templates");
				const styles = catalog.styles as { id: string; frame: string }[];
				const matches = styles.filter((s) => s.id === values.style);
				if (matches.length > 1)
					throw failure(
						"usage",
						"Ambiguous style. Choose --frame from: " +
							matches.map((s) => terminalText(s.frame)).join(", "),
					);
				const known = matches[0];
				if (!known)
					throw failure(
						"usage",
						`script style "${values.style}" does not exist${styles.length ? ` (known: ${styles.map((s) => s.id).join(", ")})` : " (no templates installed)"}`,
						{ next: ["templates", "list"] },
					);
				frame = known.frame;
			}
			if (values.aspect && !frame)
				throw failure("usage", "--aspect goes with create --frame", {
					next: ["--help"],
				});
			let a = await client.requestOk("POST", "/api/projects/open", {
				...(dir ? { path: cliPath(io, dir) } : {}),
				create: command === "create",
				...(values.name ? { name: values.name } : {}),
			});
			let p = a.project as { id: string; path: string; revision: number };
			if (frame) {
				const applied = await client.requestOk(
					"POST",
					`/api/projects/${encodeURIComponent(p.id)}/apply`,
					{
						commands: [
							{
								type: "frame.apply",
								params: {
									frame,
									...(values.style ? { style: values.style } : {}),
									...(values.aspect ? { aspect: values.aspect } : {}),
								},
							},
						],
						actor: values.actor ?? "ai",
						label: startLabel(findFrame(frame) ?? { label: frame }),
					},
				);
				p = { ...p, revision: Number(applied.revision) };
				a = { ...a, project: p, frame };
				// the daemon puts the style's references in with the start (스타일 레퍼런스 넣기) and says what it did
				if (applied.style_references)
					a = { ...a, style_references: applied.style_references };
			}
			// after the frame and its style, which says the language the channel is remembered for (#2944)
			a = await made(a);
			if (frame) {
				// a HyperFrames frame's picture is a composition: its starter goes into the project now (no undo entry)
				const catalog = await client.requestOk("GET", "/api/templates");
				const info = (
					catalog.frames as { id: string; composition: unknown }[]
				).find((f) => f.id === frame);
				if (info?.composition) {
					const job = await submitJob(
						client,
						`/api/projects/${encodeURIComponent(p.id)}`,
						{ type: "composition.start", params: { frame } },
						true,
					);
					const record = job.job as EndedJob & { result?: unknown };
					if (record.status !== "done")
						throw jobFailure(
							"job_failed",
							record,
							`composition.start: ${jobSaid(record)}`,
						);
					a = { ...a, composition: record.result };
				}
			}
			return emit(
				io,
				json,
				a,
				`${command === "create" ? "created" : "opened"} ${p.path} (id ${p.id}, revision ${p.revision})${frame ? `, frame ${frame}${values.aspect ? ` ${values.aspect}` : ""}` : ""}${a.composition ? `, composition ${(a.composition as { dir: string }).dir}/` : ""}${goesTo}${styleReferencesLines(a.style_references)}`,
			);
		}
		if (command === "job-cancel") {
			const id = args[0];
			if (!id) throw failure("usage", "job-cancel needs a job id");
			await client.requestOk(
				"POST",
				`/api/jobs/${encodeURIComponent(id)}/cancel`,
			);
			// Wait for the worker to stop so the caller sees the final status.
			return emitJob(
				io,
				json,
				await withUploadOutcome(client, await jobStatus(client, id, true)),
				true,
			);
		}
		if (command === "job-status") {
			const id = args[0];
			if (!id) throw failure("usage", "job-status needs a job id");
			return emitJob(
				io,
				json,
				await withUploadOutcome(
					client,
					await jobStatus(client, id, values.wait === true),
				),
			);
		}

		if (command === "publish") {
			const out = await runPublish(
				args,
				{
					...paramsOption(values.params),
					...(values.name ? { name: values.name } : {}),
					...(values.file ? { file: values.file } : {}),
					...(values.from ? { from: values.from } : {}),
					...(values["dry-run"] === true ? { dryRun: true } : {}),
					report: {
						...(values.channel !== undefined
							? { channel: values.channel }
							: {}),
						...(values.days !== undefined ? { days: values.days } : {}),
						...(values.tone !== undefined ? { tone: values.tone } : {}),
						...(values.video !== undefined ? { video: values.video } : {}),
						...(values.sort !== undefined ? { sort: values.sort } : {}),
						...(values.limit !== undefined ? { limit: values.limit } : {}),
					},
					cwd: io.cwd,
					...(values.redirect ? { redirect: values.redirect } : {}),
					...(values.approve ? { approve: values.approve } : {}),
					wait: values.wait === true,
					...(values.at !== undefined ? { at: values.at } : {}),
					notice: (line) => io.err(line),
				},
				client,
			);
			if (!("job" in out))
				return (
					// these lines hold a service's words and stored text on stdout, which `cleanErrors` leaves alone
					emit(io, json, out.value, terminalLines(out.human)) || (out.code ?? 0)
				);
			const popened = await openProject();
			const pbase = `/api/projects/${encodeURIComponent((popened.project as { id: string }).id)}`;
			if (out.job.type === "publish.history") {
				const a = await client.requestOk("GET", `${pbase}/publishing/copy`);
				const steps = a.history as { at: string; label: string }[];
				return emit(
					io,
					json,
					a,
					steps.length
						? steps
								.map(
									(s, i) =>
										`${String(i).padStart(3)}  ${s.at.slice(0, 19)}Z  ${copyLabelText(s.label)}`,
								)
								.join("\n")
						: "no saved words yet",
				);
			}
			if (out.job.type === "publish.channel") {
				const names = Object.keys(out.job.params).length > 0;
				const a = await client.requestOk(
					names ? "POST" : "GET",
					`${pbase}/publishing/channel`,
					...(names ? [out.job.params] : []),
				);
				return emit(
					io,
					json,
					a,
					terminalLines(
						videoChannelLines(a as unknown as VideoChannelAnswer).join("\n"),
					),
				);
			}
			if (out.job.type === "publish.copy") {
				const has = Object.keys(out.job.params).length > 0;
				const a = await client.requestOk(
					has ? "POST" : "GET",
					`${pbase}/publishing/copy`,
					...(has ? [out.job.params] : []),
				);
				const c = a.copy as {
					title: string;
					description: string;
					tags: string[];
					pinnedComment: string;
					pinnedTemplate?: string;
				} | null;
				return emit(
					io,
					json,
					a,
					c
						? `title: ${c.title}\ndescription: ${c.description}\ntags: ${c.tags.join(", ")}\npinned comment: ${c.pinnedComment}${c.pinnedTemplate ? `\npinned_template: ${c.pinnedTemplate}` : ""}`
						: 'no saved words for this project (publish copy --params {"title":"..."})',
				);
			}
			// Only this CLI sees the caller's original file path (#1526).
			let imported: ImportedFile | undefined;
			if (values.file && /^publish\.(review|upload)$/.test(out.job.type)) {
				const r = await resolvePublishFile(
					values.file,
					cliPath(io, values.file),
					popened.project as {
						path: string;
						output_path: string;
						publish_dir: string;
					},
				);
				Object.assign(
					out.job.params,
					r.resultFolder
						? {
								result_file: { folder: r.resultFolder, name: basename(r.file) },
							}
						: { file: r.file },
				);
				imported = r.imported;
				if (imported) io.err(importLine(imported));
			}
			const withImport = <T extends object>(v: T) =>
				imported ? { ...v, imported } : v;
			if (out.at !== undefined) {
				const kept = await client.requestOk(
					"POST",
					`${pbase}/publishing/schedules`,
					{
						params: out.job.params,
						at: out.at,
					},
				);
				const s = kept.schedule as {
					id: string;
					at: string;
					title: string;
					platform: string;
				};
				return emit(
					io,
					json,
					withImport(kept),
					[
						`scheduled ${s.id}: "${s.title}" to ${s.platform} at ${localTime(s.at)} (${s.at})`,
						"nothing is sent now. At that time the daemon sends it only if the file and words still match the approval;",
						"it is never sent early, and not at all (`missed`) if the daemon or the Mac was off for over 30 minutes.",
						`see: publish schedule list; cancel: publish schedule cancel ${s.id}`,
					].join("\n"),
				);
			}
			const review = out.job.type === "publish.review";
			const metrics = out.job.type === "publish.metrics";
			const done = await submitJob(
				client,
				pbase,
				out.job,
				review || metrics || values.wait,
			);
			const job = done.job as { status: string; result?: unknown };
			if (metrics && job.status === "done" && !json)
				io.out(
					publishMetricsText((job.result as { snapshot: Snapshot }).snapshot),
				);
			else if (review && job.status === "done" && !json)
				io.out(
					publishReviewText(
						job.result as { lines: string[]; problems: string[] },
					),
				);
			else if (!(review || metrics) || job.status !== "done")
				return emitJob(
					io,
					json,
					withImport(await withUploadOutcome(client, done)),
				);
			else io.out(JSON.stringify(withImport(done)));
			return 0;
		}

		if (command === "text-combos") {
			const out = await runTextCombos(client);
			return emit(io, json, out.value, out.human);
		}
		if (command === "lut") {
			const [op, file] = args;
			const strength = Number(values.intensity ?? 100);
			if (
				!values.segment ||
				!op ||
				!["import", "set", "remove"].includes(op) ||
				(op === "import"
					? args.length !== 2 || !file?.toLowerCase().endsWith(".cube")
					: args.length !== 1) ||
				(op === "set" && values.intensity === undefined) ||
				(op === "remove" && values.intensity !== undefined) ||
				values.intensity?.trim() === "" ||
				!Number.isFinite(strength) ||
				strength < 0 ||
				strength > 100
			)
				throw failure(
					"usage",
					"lut import <file.cube> [--intensity 0..100] | set --intensity 0..100 | remove, with --segment S",
				);
			const base = await projectBase();
			const props: Record<string, string | number | null> =
				op === "remove"
					? { lut: null, lut_intensity: null }
					: { lut_intensity: strength / 100 };
			if (file) {
				const source = Bun.file(cliPath(io, file));
				if (source.size > MAX_CUBE_BYTES)
					throw failure("usage", "LUT exceeds 24 MiB");
				const imported = await client.requestOk("POST", base + "/luts/import", {
					cube: await source.text(),
				});
				props.lut = imported.path as string;
			}
			const result = await client.requestOk("POST", base + "/apply", {
				commands: [
					{
						type: "segment.set_lut",
						params: { segment_id: values.segment, props },
					},
				],
				label: "LUT 변경",
				actor: values.actor ?? "ai",
				group: values.group ?? process.env.FISHCUT_TURN,
			});
			return emit(io, json, result, "LUT " + op + " " + values.segment);
		}
		if (command === "fonts") {
			const out = await runFonts(
				args,
				{
					...(values.weight ? { weight: values.weight } : {}),
					...(values.segment ? { segment: values.segment } : {}),
					...(values.actor ? { actor: values.actor } : {}),
					...((values.group ?? process.env.FISHCUT_TURN)
						? { group: values.group ?? process.env.FISHCUT_TURN }
						: {}),
					project: projectBase,
				},
				client,
			);
			return emit(io, json, out.value, out.human);
		}
		if (command === "text-styles") {
			const group = values.group ?? process.env.FISHCUT_TURN;
			const out = await runTextStyles(
				args,
				{
					...(values.label ? { label: values.label } : {}),
					...(values.segment ? { segment: values.segment } : {}),
					...paramsOption(values.params),
					...(values.actor ? { actor: values.actor } : {}),
					...(group ? { group } : {}),
					project: projectBase,
				},
				client,
			);
			return emit(io, json, out.value, out.human);
		}
		if (command === "readings") {
			const group = values.group ?? process.env.FISHCUT_TURN;
			const out = await runReadings(
				args,
				{
					...(values.user ? { user: true } : {}),
					...(values.lang ? { lang: values.lang } : {}),
					...(values.actor ? { actor: values.actor } : {}),
					...(group ? { group } : {}),
					project: projectBase,
				},
				client,
			);
			emit(io, json, out.value, out.human);
			return out.code ?? 0;
		}
		if (command === "voice-presets") {
			const out = await runVoicePresets(
				args,
				{
					...(values.label ? { label: values.label } : {}),
					...paramsOption(values.params),
				},
				client,
			);
			return emit(io, json, out.value, out.human);
		}

		if (command === "discover") {
			// its own options and text: nothing below reads it
			if (args[0] === "shelf") {
				const out = await runDiscoverShelf(values, args.slice(1), client);
				// titles and creator names are other people's words on stdout
				return emit(io, json, out.value, terminalLines(out.human));
			}
			const ofBrowse = {
				browse: runDiscoverBrowse,
				post: runDiscoverPost,
				words: runDiscoverWords,
			};
			if (Object.hasOwn(ofBrowse, args[0] ?? "")) {
				const run = ofBrowse[args[0] as keyof typeof ofBrowse];
				const out = await run(values, args.slice(1), client);
				return emit(io, json, out.value, terminalLines(out.human));
			}
			const params = values.params ? parseJson(values.params, "--params") : {};
			if (!params || typeof params !== "object" || Array.isArray(params))
				throw failure("usage", "--params must be a JSON object");
			const body = {
				...params,
				...(values.platform ? { platform: values.platform } : {}),
				...(values.period ? { period: values.period } : {}),
				...(values.limit ? { limit: Number(values.limit) } : {}),
				...(values.style ? { style: values.style } : {}),
				// `discover link` reads a project: an open one by project_id in --params, else the --project folder
				...(args[0] === "link" &&
				(params as Record<string, unknown>).project_id === undefined
					? { project: cliPath(io, values.project ?? ".") }
					: {}),
			} as Record<string, unknown>;
			// `discover dataset install <folder>` is read by the daemon, so the folder goes as an absolute path
			if (args[0] === "dataset" && args[1] === "install" && args[2])
				body.path = cliPath(io, args[2]);
			if (values["tiktok-oembed"]) {
				if (
					args[0] !== "import" ||
					!args[1] ||
					values.file ||
					body.tiktok_oembed === false
				)
					throw failure(
						"usage",
						"--tiktok-oembed needs a single discover import <TikTok URL>",
					);
				body.tiktok_oembed = true;
			}
			if (values.thumbnail !== undefined) {
				if (args[0] !== "import" || values.file)
					throw failure(
						"usage",
						'--thumbnail goes with `discover import <url>`; a record of --file takes "thumbnail": "<path>" instead',
					);
				body.thumbnail = cliPath(io, values.thumbnail);
			}
			if (values.file) {
				const records = parseJson(
					readFileSync(cliPath(io, values.file), "utf8"),
					"--file",
				);
				// a picture path in a record is read against this folder, like --thumbnail (the daemon takes absolute paths only)
				body.candidates = Array.isArray(records)
					? records.map((r) =>
							r && typeof r === "object" && typeof r.thumbnail === "string"
								? { ...r, thumbnail: cliPath(io, r.thumbnail) }
								: r,
						)
					: records;
			}
			const answer = await runDiscover(args, body, client);
			emit(io, json, answer, JSON.stringify(answer, null, 2));
			return discoverFailed(args[0], answer) ? 1 : 0;
		}

		if (command === "phone") {
			if (values.workspace && values.project !== undefined)
				throw failure("usage", "choose either --workspace or --project");
			let path = "/api/phone-pairing";
			if (!values.workspace) {
				const { project } = await openProject();
				path += `/${encodeURIComponent((project as { id: string }).id)}`;
			}
			const [action, device] = args;
			if (action === "pair" && args.length === 1) {
				const result = expectOk(await client.request("POST", path));
				return emit(io, json, result, String(result.url));
			}
			if (action === "devices" && args.length === 1) {
				const result = expectOk(await client.request("GET", path));
				const devices = result.devices as { id: string; name: string }[];
				const rows = devices.map((d) => `${d.id}  ${terminalText(d.name)}`);
				return emit(io, json, result, rows.join("\n") || "No paired phones");
			}
			if (action === "revoke" && args.length === 2 && device) {
				const result = expectOk(
					await client.request(
						"DELETE",
						`${values.workspace ? "/api/phone-pairing/workspace/devices" : path}/${encodeURIComponent(device)}`,
					),
				);
				return emit(io, json, result, "Phone disconnected");
			}
			throw failure(
				"usage",
				"phone needs pair, devices or revoke <device-id>",
				{
					next: ["--help"],
				},
			);
		}

		if (
			command === "agent" &&
			values.workspace &&
			(values.project !== undefined ||
				values.all ||
				args[0] === "default-model" ||
				args[0] === "default-permission" ||
				args[0] === "thinking")
		)
			throw failure(
				"usage",
				"--workspace cannot be combined with --project, --all, default-model, default-permission or thinking",
			);
		if (command === "agent" && args[0] === "thinking") {
			const [, level] = args;
			if (
				args.length > 2 ||
				(values.reset && level !== undefined) ||
				(level !== undefined && !isPiThinkingLevel(level))
			)
				throw failure(
					"usage",
					`agent thinking [${PI_THINKING_LEVELS.join("|")} | --reset]`,
				);
			const answer =
				values.reset || level !== undefined
					? await client.requestOk("PUT", "/api/agent/thinking/default", {
							thinking_level: level ?? null,
						})
					: await client.requestOk("GET", "/api/agent/models");
			const catalog = answer as unknown as PiAgentCatalog;
			const supported = catalog.available_thinking_levels?.length
				? catalog.available_thinking_levels.join(", ")
				: "none";
			return emit(
				io,
				json,
				answer,
				`Fishcut default thinking: ${catalog.default_thinking_level == null ? "follow Pi" : terminalText(catalog.default_thinking_level)}
Effective thinking: ${catalog.thinking_level == null ? "none" : terminalText(catalog.thinking_level)}
Supported levels: ${supported}`,
			);
		}
		if (command === "agent" && args[0] === "default-model") {
			const [, model] = args;
			if (
				args.length > 2 ||
				(values.reset && model !== undefined) ||
				values.model !== undefined
			)
				throw failure("usage", "agent default-model [ID | --reset]");
			const answer =
				values.reset || model !== undefined
					? await client.requestOk("PUT", "/api/agent/models/default", {
							model: model ?? null,
						})
					: await client.requestOk("GET", "/api/agent/models");
			return emit(
				io,
				json,
				answer,
				`Fishcut default: ${answer.default_model == null ? "follow Pi" : terminalText(String(answer.default_model))}
Available selection: ${answer.model == null ? "none" : terminalText(String(answer.model))}`,
			);
		}
		if (command === "agent" && args[0] === "default-permission") {
			const [, mode] = args;
			if (args.length > 2 || (mode !== undefined && !isPiPermissionMode(mode)))
				throw failure("usage", "agent default-permission [default | yolo]");
			const answer = await client.requestOk(
				mode === undefined ? "GET" : "PUT",
				"/api/agent/permission-mode",
				mode === undefined ? undefined : { mode },
			);
			return emit(
				io,
				json,
				answer,
				`New conversations start in: ${String(answer.default_permission_mode)}`,
			);
		}
		if (command === "agent" && args[0] === "providers") {
			const [, sub = "list", id] = args;
			const show = (answer: Record<string, unknown>) => {
				if (!json && answer.revoked === false)
					io.err(
						"the ChatGPT sign-in is gone from this computer, but OpenAI did not confirm that it ended there",
					);
				return emit(
					io,
					json,
					answer,
					providerLines(answer.providers as PiAgentProvider[]),
				);
			};
			if (sub === "list" && args.length === 2)
				return show(await client.requestOk("GET", "/api/agent/providers"));
			if (sub === "login" && id && args.length === 3) {
				const how = {
					wait: values.wait === true,
					notice: (text: string) => io.err(text),
				};
				const login =
					id === CLAUDE_CODE
						? await connectClaudeCode(client, how)
						: await loginProvider(client, id, how);
				return emit(io, json, login.value, login.human);
			}
			if (sub === "register" && id && args.length === 3) {
				const params = values.params
					? parseJson(
							values.params === "-" ? await io.stdin() : values.params,
							"--params",
						)
					: {};
				if (!params || typeof params !== "object" || Array.isArray(params))
					throw failure(
						"usage",
						"agent providers register needs a JSON object in --params (or --params - for stdin)",
					);
				return show(
					await client.requestOk("POST", "/api/agent/providers", {
						...(params as Record<string, unknown>),
						id,
					}),
				);
			}
			if (sub === "remove" && id && args.length === 3)
				return show(
					await client.requestOk(
						"DELETE",
						`/api/agent/providers/${encodeURIComponent(id)}`,
					),
				);
			throw failure(
				"usage",
				"agent providers needs list, login <ID> [--wait], register <ID> --params JSON|- or remove <ID>",
				{ next: ["--help"] },
			);
		}
		if (command === "agent" && args[0] === "history" && args.length === 1) {
			const scope = values.workspace
				? "/api/agent/workspace"
				: values.all
					? "/api/agent"
					: `${await projectBase()}/agent`;
			const answer = await client.requestOk("GET", `${scope}/conversations`);
			const rows = answer.conversations as PiConversationSummary[];
			return emit(
				io,
				json,
				answer,
				rows
					.map((r) => {
						const prefix = values.all ? `${terminalText(r.project_id)}  ` : "";
						return `${prefix}${r.id}  ${r.updated_at}  ${terminalText(r.title)}`;
					})
					.join("\n") || "No conversations",
			);
		}
		if (command === "agent") {
			const [sub, prompt] = args;
			const agentBase = values.workspace
				? "/api/agent/workspace"
				: `${await projectBase()}/agent`;
			const scoped = values.conversation
				? `?conversation=${encodeURIComponent(values.conversation)}`
				: "";
			if (sub === "new" && args.length === 1) {
				const answer = await client.requestOk(
					"POST",
					`${agentBase}/conversations`,
					{},
				);
				return emit(
					io,
					json,
					answer,
					String((answer.agent as PiAgentState).conversation_id),
				);
			}
			let answer: { [key: string]: unknown };
			if (sub === "status" && args.length === 1)
				answer = await client.requestOk("GET", agentBase + scoped);
			else if (sub === "cancel" && args.length === 1)
				answer = await client.requestOk(
					"POST",
					`${agentBase}/cancel${scoped}`,
					{},
				);
			else if (sub === "template" && args.length === 2 && prompt)
				answer = await client.requestOk(
					"POST",
					`${agentBase}/template${scoped}`,
					{ id: prompt },
				);
			else if (sub === "steer" && args.length === 2 && prompt?.trim())
				answer = await client.requestOk("POST", `${agentBase}/steer${scoped}`, {
					text: prompt,
					...(values["follow-up"] ? { mode: "follow_up" } : {}),
				});
			else if (sub === "prompt" && args.length === 2 && prompt?.trim()) {
				const unattended = !(process.stdin.isTTY && process.stdout.isTTY);
				answer = await client.requestOk(
					"POST",
					`${agentBase}/prompt${scoped}`,
					{
						text: prompt,
						...(unattended ? { unattended } : {}),
						...(values["use-default"]
							? { model: null }
							: values.model === undefined
								? {}
								: { model: values.model }),
						...(values.thinking === undefined
							? {}
							: {
									thinking_level:
										values.thinking === "default" ? null : values.thinking,
								}),
					},
				);
				if (
					unattended &&
					(answer.agent as PiAgentState).permission_mode === "default"
				)
					io.err(NO_TERMINAL);
			} else
				throw failure(
					"usage",
					"agent needs history, new, status, prompt <text>, steer <text>, template <proposal-id>, or cancel",
					{
						next: ["--help"],
					},
				);
			const agent = answer.agent as PiAgentState;
			emit(io, json, answer, agentStatusText(agent));
			// the last turn failed, or no model answers: `agent cancel` and `agent template` did what was asked either way
			return agent.error && sub !== "cancel" && sub !== "template" ? 1 : 0;
		}

		// Everything below works on one project.
		const dir = cliPath(io, values.project ?? ".");
		const opened = await openProject(dir);
		const id = (opened.project as { id: string }).id;
		const base = `/api/projects/${encodeURIComponent(id)}`;

		if (command === "production-file") {
			const root = (opened.project as { path?: unknown }).path;
			if (typeof root !== "string")
				throw failure(
					"production_file_project",
					"the daemon did not resolve the opened project folder",
				);
			const stream = io.stdinStream?.bind(io);
			const note = await runProductionFile(
				root,
				args,
				{
					...(values["expected-sha"] === undefined
						? {}
						: { expectedSha: values["expected-sha"] }),
					...(values.offset === undefined ? {} : { offset: values.offset }),
				},
				() => io.stdin(),
				stream,
			);
			return emit(io, json, note.answer, note.text);
		}

		if (command === "done") {
			const sub = args[0];
			const state = { set: "done", reopen: "active", clear: "auto" }[
				sub as string
			];
			if (args.length > 1 || (sub !== undefined && state === undefined))
				throw failure(
					"usage",
					"done takes nothing, `set`, `reopen` or `clear`",
					{
						next: ["--help"],
					},
				);
			const answer =
				state === undefined
					? await client.requestOk("GET", base)
					: await client.requestOk("POST", `${base}/done`, { state });
			const project = answer.project as {
				path: string;
				done?: {
					done: boolean;
					by: "published" | "person" | null;
					override: "done" | "active" | null;
				};
			};
			// a daemon from before #2083 does not say: the project is in progress then
			const d = project.done ?? { done: false, by: null, override: null };
			return emit(
				io,
				json,
				answer,
				`${project.path} ${d.done ? "done" : "in progress"}${d.by === "published" ? " (a complete publish record)" : d.by === "person" ? " (set by a person)" : ""}${d.override === "active" ? "; reverted by a person" : ""}`,
			);
		}

		if (command === "sources") {
			if (args.length > 0)
				throw failure("usage", "sources takes no words", { next: ["--help"] });
			const answer = await client.requestOk("GET", base);
			const { sources = [], analysis } = answer.project as ProjectOriginFields;
			const lines = sources.map(
				(s) =>
					`${s.role.padEnd(9)} ${s.video_id} ${s.url}${s.title ? ` "${s.title}"` : ""}${s.channel ? ` (${s.channel})` : ""}`,
			);
			if (analysis)
				lines.push(
					`analysis project of ${analysis.url}: ${analysis.reference_id ? `reference ${analysis.reference_id}` : "not downloaded"}, ${analysis.skill ? `template skill ${analysis.skill}` : "no template skill"}`,
				);
			return emit(
				io,
				json,
				{ ok: true, sources, ...(analysis ? { analysis } : {}) },
				lines.map(terminalText).join("\n") || "no sources",
			);
		}

		if (command === "versions") {
			if (args.length > 0)
				throw failure("usage", "versions takes no words", { next: ["--help"] });
			const answer = await client.requestOk("GET", `${base}/versions`);
			const versions = answer.versions as {
				name: string;
				path: string;
				changed_at: string;
			}[];
			return emit(
				io,
				json,
				answer,
				versions.length === 0
					? "no CapCut draft linked to this video is there now (capcut link <draft> --project <dir>)"
					: versions
							.map((v) => `${v.changed_at} ${v.name}\n  ${v.path}`)
							.join("\n"),
			);
		}

		if (command === "giphy") {
			const [sub, input] = args;
			if (args.length !== 2 || !input?.trim()) throw giphyUsage();
			if (sub === "search" && values.seconds === undefined) {
				const raw = values.limit;
				const limit = raw === undefined ? undefined : Number(raw);
				if (
					raw !== undefined &&
					(!/^\d+$/.test(raw) ||
						!Number.isSafeInteger(limit) ||
						Number(raw) < 1)
				)
					throw failure("usage", "--limit must be a positive integer");
				const answer = await client.requestOk("POST", `${base}/giphy/search`, {
					query: input,
					...(limit === undefined ? {} : { limit }),
				});
				const candidates = answer.candidates as {
					id: string;
					title: string;
					author?: string;
				}[];
				const lines = candidates.map(
					({ id, title, author }) =>
						`${terminalText(id)}  ${terminalText(title)}${author ? ` (${terminalText(author)})` : ""}`,
				);
				return emit(io, json, answer, lines.join("\n") || "No GIPHY results");
			}
			if (sub === "import" && values.limit === undefined) {
				const raw = values.seconds;
				const seconds = raw === undefined ? undefined : Number(raw);
				if (
					raw !== undefined &&
					(!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw) ||
						!Number.isFinite(seconds) ||
						Number(raw) <= 0)
				)
					throw failure("usage", "--seconds must be a positive number");
				const answer = await client.requestOk("POST", `${base}/giphy/import`, {
					id: input,
					...(seconds === undefined ? {} : { seconds }),
				});
				return emit(
					io,
					json,
					answer,
					`Imported GIPHY asset_id ${terminalText(String(answer.asset_id))}; use this ID with segment.insert`,
				);
			}
			throw giphyUsage();
		}

		if (command === "show") {
			const a = await client.requestOk("GET", base);
			const p = a.project as {
				path: string;
				revision: number;
				base_revision?: string;
				undo: { label: string; actor: string }[];
				redo: unknown[];
			};
			if (values.doc) return emit(io, json, a, JSON.stringify(a.doc, null, 2));
			return emit(
				io,
				json,
				a,
				`${p.path} revision ${p.revision}, ${baseText(p.base_revision)}, ${p.undo.length} undo, ${p.redo.length} redo${p.undo.length ? `\nlast: ${p.undo.at(-1)?.label} (${p.undo.at(-1)?.actor})` : ""}`,
			);
		}
		if (command === "apply") {
			let text: string;
			if (values.file)
				text = readFileSync(resolve(io.cwd, values.file), "utf8");
			else if (args[0] && args[0] !== "-") text = args[0];
			else text = await io.stdin();
			const input = parseJson(text, "the batch");
			const commands =
				typeof input === "object" &&
				input !== null &&
				!Array.isArray(input) &&
				"commands" in input
					? (input as { commands: unknown }).commands
					: input;
			const group = values.group ?? process.env.FISHCUT_TURN;
			const a = await client.requestOk("POST", `${base}/apply`, {
				commands,
				actor: values.actor ?? "ai",
				label: values.label ?? "AI 편집",
				...(group ? { group } : {}),
				dry_run: values["dry-run"] === true,
				...(values["base-revision"] !== undefined
					? { base_revision: values["base-revision"] }
					: {}),
			});
			// a daemon from before #1889 ignores the base and answers none: the batch went through unchecked (#1919)
			if (
				values["base-revision"] !== undefined &&
				a.base_revision === undefined
			)
				io.err(
					client.olderBuildWarning(
						health,
						`does not know --base-revision (#1889): it did not check the base revision and ${a.dry_run ? "previewed the batch on" : "applied the batch to"} the project as it is now`,
					),
				);
			const ids = a.changed_ids as string[];
			return emit(
				io,
				json,
				a,
				`${a.dry_run ? `dry run, nothing applied (${baseText(a.base_revision)}): would change` : `applied (revision ${String(a.revision)}, ${baseText(a.base_revision)}), changed`} ${ids.length} node${ids.length === 1 ? "" : "s"}${ids.length ? `: ${ids.join(", ")}` : ""}`,
			);
		}
		if (command === "guides") {
			const group = values.group ?? process.env.FISHCUT_TURN;
			const out = await runGuides(
				args,
				{
					...(values.x !== undefined ? { x: values.x } : {}),
					...(values.y !== undefined ? { y: values.y } : {}),
					...(values.at !== undefined ? { at: values.at } : {}),
					...(values.name !== undefined ? { name: values.name } : {}),
					...(values.preset !== undefined ? { preset: values.preset } : {}),
					...(values.columns !== undefined ? { columns: values.columns } : {}),
					...(values.rows !== undefined ? { rows: values.rows } : {}),
					...(values.gap !== undefined ? { gap: values.gap } : {}),
					...(values.margin !== undefined ? { margin: values.margin } : {}),
					...(values.size !== undefined ? { size: values.size } : {}),
					...(values.actor ? { actor: values.actor } : {}),
					...(group ? { group } : {}),
				},
				client,
				base,
			);
			return emit(io, json, out.value, out.human);
		}
		if (command === "notes" || command === "review") {
			const group = values.group ?? process.env.FISHCUT_TURN;
			const out =
				command === "notes"
					? await runNotes(
							args,
							{
								...(values.text !== undefined ? { text: values.text } : {}),
								...(values.at !== undefined ? { at: values.at } : {}),
								...(values.end !== undefined ? { end: values.end } : {}),
								...(values.segment ? { segment: values.segment } : {}),
								...(values.line ? { line: values.line } : {}),
								...(values.reference ? { reference: values.reference } : {}),
								...(values.entry ? { entry: values.entry } : {}),
								...(values.actor ? { actor: values.actor } : {}),
								...(group ? { group } : {}),
								all: values.all === true,
							},
							client,
							base,
						)
					: await runReview(
							{
								...(values.reviewer ? { reviewer: values.reviewer } : {}),
								...(values.rounds !== undefined
									? { rounds: values.rounds }
									: {}),
								...(values.report ? { report: values.report } : {}),
								...(group ? { group } : {}),
								apply: values.apply === true,
								cwd: io.cwd,
							},
							client,
							base,
						);
			emit(io, json, out.value, out.human);
			return out.code ?? 0;
		}
		if (command === "reference" && args[0] === "template-skill") {
			const params = values.params === "-" ? await io.stdin() : values.params;
			const out = await runTemplateSkill(
				args[1],
				{
					...(values.frame ? { frame: values.frame } : {}),
					...(values.out ? { out: cliPath(io, values.out) } : {}),
					...(params ? { judgement: parseJson(params, "--params") } : {}),
					install: values.install === true,
					...(values.project !== undefined
						? { project: cliPath(io, values.project) }
						: {}),
				},
				client,
				base,
			);
			return emit(io, json, out.value, out.human);
		}
		if (command === "reference" && args[0] === "remake") {
			const r = await runRemake(
				args[1],
				{
					...(values["draft-out"]
						? { draftOut: cliPath(io, values["draft-out"]) }
						: {}),
					...(values.bundle ? { bundle: cliPath(io, values.bundle) } : {}),
					...(values["audio-file"]
						? {
								audioFile: cliPath(io, values["audio-file"]),
								...(values["audio-sha256"]
									? { audioSha256: values["audio-sha256"] }
									: {}),
								...(values["audio-source-url"]
									? { audioSourceUrl: values["audio-source-url"] }
									: {}),
							}
						: {}),
					...(values.methods ? { methods: cliPath(io, values.methods) } : {}),
					...(values["project-out"]
						? { projectOut: cliPath(io, values["project-out"]) }
						: {}),
					...(values.name ? { name: values.name } : {}),
					log: (line) => {
						if (!json) io.err(line);
					},
				},
				client,
				base,
				dir,
			);
			const c = r.summary.counts as { [k: string]: unknown };
			return emit(
				io,
				json,
				r,
				[
					`remake of ${args[1]}: project ${r.project}`,
					`draft ${r.draft}`,
					`cuts ${String(c.cuts)} ${JSON.stringify(c.cuts_by_method)} filled ${String(c.cuts_filled)}, texts ${String(c.texts)} from ${String(c.text_readings)} OCR readings, ${String(c.text_dropped)} dropped (in-animation ${String(c.text_animation_in)}), sfx placed ${String(c.sfx_placed)} skipped ${String(c.sfx_skipped)}, bgm ${String(c.bgm)} (${String(c.bgm_status)})`,
					`summary ${join(dirname(r.draft), "remake-summary.json")}`,
				].join("\n"),
			);
		}
		if (command === "reference") {
			const group = values.group ?? process.env.FISHCUT_TURN;
			const out = await runReference(
				args,
				{
					...paramsOption(values.params),
					...(values.actor ? { actor: values.actor } : {}),
					...(values.label ? { label: values.label } : {}),
					...(values.at !== undefined ? { at: values.at } : {}),
					...(values.shots !== undefined ? { shots: values.shots } : {}),
					...(group ? { group } : {}),
					notice: (line) => io.err(line),
				},
				client,
				base,
				(input) => cliPath(io, input),
			);
			if ("job" in out) {
				if (out.job.type === "reference.download" && !json)
					io.err(REFERENCE_RIGHTS_NOTICE);
				const done = await submitJob(client, base, out.job, values.wait);
				const code = emitJob(io, json, done);
				if (!values.wait || json) return code;
				const job = done.job as {
					type: string;
					status: string;
					result?: unknown;
				};
				if (job.type === "reference.sfx" && job.status === "done")
					io.out(sfxMatchSummary(job.result as never));
				if (job.type === "reference.previz" && job.status === "done")
					io.out(previzSummary(job.result as never));
				return code;
			}
			return emit(io, json, out.value, out.human);
		}
		if (command === "captions") {
			const group = values.group ?? process.env.FISHCUT_TURN;
			const out = await runCaptions(
				args,
				{
					...(values.lang ? { lang: values.lang } : {}),
					...(values.track ? { track: values.track } : {}),
					...(values.actor ? { actor: values.actor } : {}),
					...(group ? { group } : {}),
					input: () =>
						values.file
							? Promise.resolve(
									readFileSync(resolve(io.cwd, values.file), "utf8"),
								)
							: io.stdin(),
				},
				client,
				base,
			);
			if ("job" in out) {
				const answer = await submitJob(client, base, out.job, values.wait);
				return emitJob(io, json, answer);
			}
			return emit(io, json, out.value, out.human);
		}
		if (command === "cuts") {
			const group = values.group ?? process.env.FISHCUT_TURN;
			const out = await runCuts(
				args,
				{
					...paramsOption(values.params),
					...(values.pick ? { pick: values.pick } : {}),
					all: values.all === true,
					...(values.actor ? { actor: values.actor } : {}),
					...(values.label ? { label: values.label } : {}),
					...(group ? { group } : {}),
				},
				client,
				base,
			);
			if ("job" in out) {
				const done = await submitJob(client, base, out.job, values.wait);
				const code = emitJob(io, json, done);
				if (!values.wait || json) return code;
				const job = done.job as { status: string; result: unknown };
				if (job.status === "done")
					io.out(suggestionLines(job.result as CutSuggestions));
				return code;
			}
			emit(io, json, out.value, out.human);
			return out.code ?? 0;
		}
		if (command === "undo" || command === "redo") {
			const a = await client.requestOk("POST", `${base}/${command}`);
			const list = (a.undone ?? a.redone) as { label: string }[];
			return emit(
				io,
				json,
				a,
				list.length === 0
					? `nothing to ${command}`
					: `${command === "undo" ? "undid" : "redid"} ${list.map((e) => e.label).join(", ")} (revision ${String(a.revision)})`,
			);
		}
		if (command === "jobs") {
			if (values.types) {
				const a = await client.requestOk("GET", "/api/job-types");
				const list = a.job_types as { type: string; description: string }[];
				return emit(
					io,
					json,
					a,
					list.map((t) => `${t.type.padEnd(16)} ${t.description}`).join("\n"),
				);
			}
			const a = await client.requestOk("GET", `${base}/jobs`);
			const list = a.jobs as { id: string; type: string; status: string }[];
			return emit(
				io,
				json,
				a,
				list.map((j) => `${j.id} ${j.type} ${j.status}`).join("\n") ||
					"no jobs",
			);
		}
		if (command === "language") {
			if (args[0] !== "check")
				throw failure("usage", "language needs check", { next: ["--help"] });
			const q = values.lang
				? `?language=${encodeURIComponent(values.lang)}`
				: "";
			const a = await client.requestOk("GET", `${base}/language-check${q}`);
			const check = a.check as {
				ok: boolean;
				language: string;
				items: CheckItem[];
			};
			emit(
				io,
				json,
				a,
				[
					`language ${check.language}: ${check.ok ? "PASS" : "FAIL"}`,
					...checkLines(check.items),
				].join("\n"),
			);
			return check.ok ? 0 : 1;
		}
		if (command === "style") {
			if (args[0] !== "check")
				throw failure("usage", "style needs check", { next: ["templates"] });
			const q = values.style
				? `?style=${encodeURIComponent(values.style)}`
				: "";
			const a = await client.requestOk("GET", `${base}/style-check${q}`);
			const report = a.report as {
				ok: boolean;
				style: string;
				frame: string;
				duration_us: number;
				checks: {
					id: string;
					level: string;
					ok: boolean;
					message: string;
					value?: unknown;
					limit?: unknown;
				}[];
				checklist: { item: string; check: string | null }[];
			};
			const lines = [
				`style ${report.style} (frame ${report.frame}), ${(report.duration_us / 1e6).toFixed(2)}s: ${report.ok ? "PASS" : "FAIL"}`,
				...report.checks.map(
					(c) =>
						`  ${c.ok ? "ok  " : c.level === "warn" ? "warn" : "FAIL"} ${c.id.padEnd(18)} ${c.value !== undefined ? String(c.value) : ""}${c.limit !== undefined ? ` (limit ${String(c.limit)})` : ""} - ${c.message}`,
				),
				"  review by a person:",
				...report.checklist
					.filter((c) => c.check === null)
					.map((c) => `    [ ] ${c.item}`),
			];
			emit(io, json, a, lines.join("\n"));
			return report.ok ? 0 : 1;
		}
		if (command === "export") {
			const params: { [key: string]: unknown } = values.params
				? (parseJson(values.params, "--params") as { [key: string]: unknown })
				: {};
			if (values.out) params.out = values.out;
			if (values.name !== undefined) params.name = values.name;
			if (values.crf !== undefined) params.crf = Number(values.crf);
			for (const key of [
				"resolution",
				"bitrate",
				"codec",
				"container",
				"fps",
				"audio",
			] as const)
				if (values[key] !== undefined) params[key] = values[key];
			if (values["bitrate-kbps"] !== undefined)
				params.bitrate_kbps = Number(values["bitrate-kbps"]);
			if (values["no-video"]) params.video = false;
			if (values.folder !== undefined)
				params.folder = cliPath(io, values.folder);
			if (values["cover-at"] !== undefined) {
				const seconds = Number(values["cover-at"]);
				if (!Number.isFinite(seconds) || seconds < 0)
					throw failure("usage", "--cover-at takes seconds (>= 0)", {
						next: ["--help"],
					});
				params.cover_us = Math.round(seconds * 1e6);
			}
			if (values["cover-image"] !== undefined)
				params.cover_asset = values["cover-image"];
			const answer = await submitJob(
				client,
				base,
				{ type: "export.render", params },
				values.wait,
			);
			return emitJob(io, json, answer);
		}
		if (command === "audio-forecast") {
			const params: { [key: string]: unknown } = values.params
				? (parseJson(values.params, "--params") as { [key: string]: unknown })
				: {};
			const done = await submitJob(
				client,
				base,
				{ type: "audio.forecast", params },
				values.wait,
			);
			return emitJob(io, json, done);
		}
		if (command === "sfx-level") {
			const params: { [key: string]: unknown } = values.params
				? (parseJson(values.params, "--params") as { [key: string]: unknown })
				: {};
			if (values.apply) params.apply = true;
			if (values.segment !== undefined)
				params.segment_ids = values.segment
					.split(",")
					.map((id) => id.trim())
					.filter((id) => id !== "");
			if (values["base-revision"] !== undefined)
				params.base_revision = values["base-revision"];
			const done = await submitJob(
				client,
				base,
				{ type: "audio.sfx_level", params },
				values.wait,
			);
			return emitJob(io, json, done);
		}
		if (command === "frames") {
			const params: { [key: string]: unknown } = values.params
				? (parseJson(values.params, "--params") as { [key: string]: unknown })
				: {};
			const secondsToUs = (text: string, flag: string): number => {
				const seconds = Number(text);
				if (text.trim() === "" || !Number.isFinite(seconds) || seconds < 0)
					throw failure(
						"usage",
						`${flag} takes seconds (>= 0), got "${text}"`,
						{
							next: ["--help"],
						},
					);
				return Math.round(seconds * 1e6);
			};
			if (values.at !== undefined)
				params.at_us = values.at.split(",").map((t) => secondsToUs(t, "--at"));
			if (values.segments) params.segments = true;
			if (values.every !== undefined) {
				const step = secondsToUs(values.every, "--every");
				if (step === 0)
					throw failure("usage", "--every takes seconds above 0", {
						next: ["--help"],
					});
				params.every_us = step;
			}
			if (values.out) params.out = values.out;
			if (values["no-sheet"]) params.sheet = false;
			if (values.guides) params.guides = true;
			const done = await submitJob(
				client,
				base,
				{ type: "frames.render", params },
				values.wait,
			);
			const code = emitJob(io, json, done);
			if (!values.wait || json) return code;
			const job = done.job as {
				status: string;
				result: {
					evidence?: string[];
					frames?: number;
					guides_drawn?: boolean;
				} | null;
			};
			if (job.status === "done" && job.result?.guides_drawn)
				io.out(
					`${job.result.frames} frames with the guide lines drawn: not visual_check evidence (run frames without --guides for that)`,
				);
			if (job.status === "done" && job.result?.evidence)
				io.out(
					`${job.result.frames} frames. evidence: stage done visual_check ${job.result.evidence.map((f) => `--evidence ${f}`).join(" ")}`,
				);
			return code;
		}
		if (command === "job" || command === "speech") {
			const sub = args[0];
			if (command === "speech" && sub === "voice") {
				const asked = values.params ? parseJson(values.params, "--params") : {};
				const query = new URLSearchParams(
					Object.entries(asked as object).map(([k, v]): [string, string] => [
						k,
						String(v),
					]),
				);
				const a = await client.requestOk(
					"GET",
					`${base}/speech/voice?${query}`,
				);
				return emit(
					io,
					json,
					a,
					terminalLines(
						narrationVoiceText(
							a as unknown as Parameters<typeof narrationVoiceText>[0],
						),
					),
				);
			}
			if (
				command === "speech" &&
				sub !== "synthesize" &&
				sub !== "align" &&
				sub !== "sample"
			)
				throw failure(
					"usage",
					"speech needs voice, synthesize, align or sample",
					{
						next: ["jobs", "--types"],
					},
				);
			const type = command === "speech" ? `speech.${sub}` : sub;
			if (!type)
				throw failure("usage", "job needs a job type", {
					next: ["jobs", "--types"],
				});
			const params = values.params ? parseJson(values.params, "--params") : {};
			const answer = await submitJob(
				client,
				base,
				{ type, params },
				values.wait,
			);
			return emitJob(io, json, await withUploadOutcome(client, answer));
		}
		throw failure("usage", `unknown command "${command}"`, {
			next: ["--help"],
		});
	} catch (error) {
		// every next command, this CLI's or the daemon's, spelled with the name this CLI was run by (#2248)
		const e = asInvoked(
			error instanceof CliFailure
				? error.error
				: (error as { code?: string }).code ===
							"ERR_PARSE_ARGS_UNKNOWN_OPTION" ||
						(error as { code?: string }).code ===
							"ERR_PARSE_ARGS_INVALID_OPTION_VALUE"
					? failure("usage", (error as Error).message, {
							next: ["--help"],
						}).error
					: failureOf(error, "internal"),
		);
		if (json) io.out(JSON.stringify({ ok: false, error: e }));
		else {
			io.err(`error ${e.code}: ${e.message}`);
			const details = e.details as
				| { index?: number; path?: string; code?: string; message?: string }[]
				| undefined;
			if (Array.isArray(details))
				for (const d of details)
					io.err(`  [${d.index}] ${d.path} ${d.code}: ${d.message}`);
			for (const line of costLines(e.details)) io.err(line);
			for (const line of failureDetailLines(e.details)) io.err(line);
			for (const line of causeLines(e.details)) io.err(line);
			if (e.retryable) io.err("  retryable: yes");
			if (e.next_command) io.err(`  next: ${e.next_command}`);
		}
		return 1;
	}
}

interface CheckItem {
	kind: "line" | "text" | "picture";
	id: string;
	text?: string;
	at_us?: number;
	scripts: string[];
}

/**
 * The estimate (and the limit) a paid job's rejection carries in `details` (paid_confirmation_required,
 * paid_cost_unknown, paid_cost_over_limit; #1888): what each model is asked for, its price source and the day it was
 * checked. Nothing when the details hold no estimate.
 */
export function costLines(details: unknown): string[] {
	if (typeof details !== "object" || details === null || Array.isArray(details))
		return [];
	const { estimate, max_cost_usd: max } = details as {
		estimate?: {
			usd?: number;
			unknown?: string;
			model?: string;
			checked_on?: string;
			parts?: {
				model: string;
				usd: number;
				unit: string;
				quantity: number;
				source_url: string;
				checked_on: string;
			}[];
		};
		max_cost_usd?: number;
	};
	if (!estimate) return [];
	const usd = (n: number) => `$${Number(n.toFixed(6))}`;
	const lines =
		estimate.usd !== undefined
			? [
					`  estimated cost: about ${usd(estimate.usd)}`,
					...(estimate.parts ?? []).map(
						(x) =>
							`    ${x.model}: ${x.quantity} ${x.unit}, ${usd(x.usd)} (price from ${x.source_url}, checked ${x.checked_on})`,
					),
				]
			: [
					`  estimated cost: unknown (${estimate.unknown}${estimate.model ? `, ${estimate.model}` : ""}${estimate.checked_on ? `, price checked ${estimate.checked_on}` : ""})`,
				];
	if (typeof max === "number")
		lines.push(`  limit (max_cost_usd): ${usd(max)}`);
	return lines;
}

/** The language check as lines: text not in the language first, then the pictures to look at. */
/** The lines `create` adds when the style put references in (스타일 레퍼런스 넣기), or nothing when it had none to put. */
function styleReferencesLines(value: unknown): string {
	// a row is a saved candidate, or the video the style was made from
	type Row = { candidate_id?: string; video_id?: string };
	const name = (row: Row) =>
		row.candidate_id ??
		["template source", row.video_id].filter(Boolean).join(" ");
	const r = value as
		| {
				style: string;
				added: (Row & { reference_id: string; notes: number })[];
				skipped: (Row & { reason: string; detail?: string })[];
		  }
		| undefined;
	if (!r || (r.added.length === 0 && r.skipped.length === 0)) return "";
	return [
		"",
		`style references (${r.style}): ${r.added.length} added, ${r.skipped.length} skipped`,
		...r.added.map(
			(a) =>
				`  added ${name(a)} as ${a.reference_id} (${a.notes} note${a.notes === 1 ? "" : "s"})`,
		),
		...r.skipped.map(
			(k) =>
				`  skipped ${name(k)}: ${k.reason}${k.detail ? ` (${k.detail})` : ""}`,
		),
	].join("\n");
}

function checkLines(items: readonly CheckItem[]): string[] {
	return items.map((i) =>
		i.kind === "picture"
			? `  look   ${i.id}${i.at_us !== undefined ? ` at ${(i.at_us / 1e6).toFixed(2)}s` : ""}${i.text ? ` ${i.text}` : ""}: check the picture for words by eye`
			: `  ${i.kind.padEnd(6)} ${i.id}${i.at_us !== undefined ? ` at ${(i.at_us / 1e6).toFixed(2)}s` : ""} (${i.scripts.join(", ")}): ${i.text ?? ""}`,
	);
}

const giphyUsage = () =>
	failure(
		"usage",
		"use giphy search <query> [--limit N] or giphy import <id> [--seconds N]",
		{
			next: ["--help"],
		},
	);

const terminalText = (text: string) =>
	// biome-ignore lint/suspicious/noControlCharactersInRegex: remote names and metadata must not write terminal controls
	text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ");

function agentStatusText(agent: PiAgentState): string {
	const printable = (text: string) =>
		// biome-ignore lint/suspicious/noControlCharactersInRegex: keep remote model text from writing terminal controls
		text.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, " ");
	return [
		`Agent ${agent.running ? "running" : "idle"}${agent.model ? ` (${printable(agent.model)}${agent.thinking_level ? `, thinking: ${printable(agent.thinking_level)}` : ""})` : ""}`,
		...(agent.permission_mode
			? [`Permission mode: ${agent.permission_mode}`]
			: []),
		...(agent.error ? [`Error: ${printable(agent.error)}`] : []),
		...(agent.pending_approval
			? isPaidApproval(agent.pending_approval)
				? ["AI 작업실에서 비용을 확인하고 승인하거나 거절하세요."]
				: [
						requestText(agent.pending_approval),
						"AI 작업실에서 답하거나 agent cancel로 중지하세요.",
					]
			: []),
		...(agent.created_project_id
			? [`Created project ${printable(agent.created_project_id)}`]
			: []),
		...(agent.actions?.length
			? [
					`Actions: ${agent.actions.map((action) => `${piAgentActionLabel(action)} [${action.status}]`).join(", ")}`,
				]
			: []),
		...(agent.usage
			? [
					`Tokens: input ${agent.usage.totals.input_tokens}, output ${agent.usage.totals.output_tokens}, cache read ${agent.usage.totals.cache_read_tokens}, cache write ${agent.usage.totals.cache_write_tokens}`,
				]
			: []),
		...agent.messages.map(({ role, text }) => `${role}: ${printable(text)}`),
		...(agent.template_proposal
			? [
					`Template proposal @${printable(agent.template_proposal.name)}${agent.template_proposal.made ? " (made)" : ""}`,
					...proposalLines(agent.template_proposal),
					...(agent.template_proposal.made
						? []
						: [
								`  make and install it with: agent template ${printable(agent.template_proposal.id)}`,
							]),
				]
			: []),
		...(agent.models.length
			? [
					`Models: ${agent.models.map(({ id, label }) => `${printable(id)} (${printable(label)})`).join(", ")}`,
				]
			: []),
	].join("\n");
}

function emit(io: Io, json: boolean, value: unknown, human: string): number {
	io.out(json ? JSON.stringify(value) : human);
	return 0;
}

async function submitJob(
	client: DaemonClient,
	base: string,
	job: { type: string; params: unknown },
	wait = false,
) {
	const accepted = await client.requestOk("POST", `${base}/jobs`, job);
	if (!wait) return accepted;
	return jobStatus(client, (accepted.job as { id: string }).id, true);
}

/** The facts of a failure as indented lines: only for `details` that tell a step or a cause (#2222). */
function causeLines(details: unknown): string[] {
	if (typeof details !== "object" || details === null) return [];
	return ["step", "cause", "system_code", "failure_code"].some(
		(key) => key in details,
	)
		? detailLines(details).map((line) => `  ${line}`)
		: [];
}

/** Exit code 1 for a failed job, and for a canceled one unless cancelling was the request. */
function emitJob(
	io: Io,
	json: boolean,
	a: { [key: string]: unknown },
	cancelAsked = false,
): number {
	const job = a.job as {
		id: string;
		type: string;
		status: string;
		progress: number;
		error: unknown;
		failure?: unknown;
		result?: unknown;
	};
	// an upload that may have been published ends its job `done`: the publish decides here, not the job (#2223)
	const upload = uploadProblem(a);
	if (upload && !(cancelAsked && a.outcome === "canceled")) {
		io.out(json ? JSON.stringify(a) : terminalLines(upload.lines.join("\n")));
		return upload.code;
	}
	// the job ends `done` with the sounds that came: the ones that did not are a failure the person must see
	const missed =
		job.type === "library.install_starter" ? starterFailures(job.result) : [];
	const code =
		job.status === "failed" ||
		(job.status === "canceled" && !cancelAsked) ||
		missed.length > 0
			? 1
			: 0;
	if (json) {
		io.out(JSON.stringify(a));
		return code;
	}
	const result = job.result as
		| {
				path?: unknown;
				integrated_loudness_lufs?: unknown;
				loudness_target_lufs?: unknown;
				loudness_delta_lu?: unknown;
				loudness_warning?: unknown;
				true_peak_dbtp?: unknown;
				voice_note?: unknown;
		  }
		| null
		| undefined;
	const jobError = jobErrorText(job.error);
	const audioMetrics =
		(job.type === "export.render" || job.type === "audio.forecast") && result
			? [
					typeof result.integrated_loudness_lufs === "number"
						? ` LUFS ${result.integrated_loudness_lufs.toFixed(1)}${typeof result.loudness_target_lufs === "number" ? `/${result.loudness_target_lufs.toFixed(1)}` : ""}${typeof result.loudness_delta_lu === "number" ? ` (${result.loudness_delta_lu >= 0 ? "+" : ""}${result.loudness_delta_lu.toFixed(1)} LU)` : ""}`
						: "",
					typeof result.true_peak_dbtp === "number"
						? ` peak ${result.true_peak_dbtp.toFixed(1)} dBTP`
						: "",
				].join("")
			: "";
	io.out(
		terminalLines(
			`${job.id} ${job.type} ${job.status} ${Math.round(job.progress * 100)}%${typeof result?.path === "string" ? ` ${result.path}` : ""}${audioMetrics}${jobError ? ` error: ${jobError}` : ""}`,
		),
	);
	if (typeof result?.voice_note === "string")
		io.out(terminalLines(result.voice_note));
	const why = job.status === "failed" ? asFailure(job.failure) : undefined;
	if (why) {
		for (const line of causeLines(why.details)) io.err(line);
		io.err(`  retryable: ${why.retryable ? "yes" : "no"}`);
	}
	for (const one of missed) io.err(`  not installed: ${one.id}: ${one.error}`);
	if (typeof result?.loudness_warning === "string")
		io.out(terminalLines(`warning: ${result.loudness_warning}`));
	// the forecast says what it did not read (an export reads the muxed file again)
	if (job.type === "audio.forecast" && job.status === "done") {
		const gaps = (result as { not_checked?: unknown } | null | undefined)
			?.not_checked;
		if (Array.isArray(gaps))
			for (const gap of gaps)
				if (typeof gap === "string")
					io.out(terminalLines(`not checked: ${gap}`));
	}
	// 효과음 음량 정하기: the voice level, then one line per sound effect (#2362)
	if (job.type === "audio.sfx_level" && job.status === "done")
		for (const line of sfxLevelLines(result)) io.out(terminalLines(line));
	// a finished upload: what did not come with it, and the pinned comment the person posts and pins by hand (#1867)
	if (job.type === "publish.upload" && job.status === "done")
		for (const line of uploadDoneLines(result)) io.out(terminalLines(line));
	return code;
}

function jobErrorText(value: unknown): string | null {
	if (typeof value === "string") return value || null;
	if (!value || typeof value !== "object")
		return value === null ? null : "job failed";
	const error = value as { code?: unknown; message?: unknown };
	const message =
		typeof error.message === "string" ? error.message : "job failed";
	return typeof error.code === "string" ? `${error.code}: ${message}` : message;
}
