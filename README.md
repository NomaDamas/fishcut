<p align="center">
  <img src="apps/web/pwa/fishcut-192.png" alt="" width="72" height="72">
</p>

<h1 align="center">fishcut</h1>

<p align="center">
  <b>Give your agent a video editor.</b><br>
  An open-source harness for short-form video. Your agent cuts from the command line,<br>
  you fix it on the timeline, and both of you share one undo history.
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> |
  <a href="https://fishcut.nomadamas.org/en/">Website</a> |
  <a href="docs/architecture.md">Architecture</a> |
  <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <img src="docs/assets/readme-demo.gif" width="100%" alt="The fishcut editor. An agent is asked to add captions and to cut to six photos on the words they show, and the clips appear on the timeline. A person drags one caption higher, undoes their own edit and then the agent's edits with the same shortcut, redoes them all, and plays the result.">
</p>

<p align="center">
  <sub>One real session. The agent's 22-second turn is sped up, and the clock shows real time. <a href="docs/assets/readme-demo.mp4">Watch the MP4</a>. Photos: NASA/JPL-Caltech.</sub>
</p>

An agent can make a first cut in under a minute. Getting the details right still takes a person. fishcut keeps both in one document: an agent's edit is an ordinary editor command, so you can open it, change it, or undo it.

## Quick start

You need a Mac with Apple Silicon and [Homebrew](https://brew.sh).

```sh
git clone https://github.com/NomaDamas/fishcut.git
cd fishcut
sh scripts/tools/setup-macos.sh    # Bun, Node.js, Python, uv, and a pinned ffmpeg build
bun install --frozen-lockfile
bun apps/web/build.ts
(cd apps/desktop/electron && bun install --frozen-lockfile && node node_modules/electron/install.js)
./fishcut check
```

Make a project and open it:

```sh
./fishcut create --frame letterbox --name my-first-short
./fishcut web-url                  # open the printed address in your browser
```

The first narration needs a voice model. Press 「모델 받기」 in the narration step, or run `./fishcut models download supertonic-3 --wait` (Korean, 415 MB). `./fishcut models` lists the others. The first word timing then downloads its own models, which takes a few minutes once.

`bun apps/desktop/launch.ts` opens the same editor in a desktop window. Frames built with HyperFrames need `./fishcut addons install hyperframes` once.

### Use it with your agent

Start your agent in this folder and ask for a video. Claude Code, Codex, Cursor, Gemini, Pi, or anything else that can run a shell command will work.

> Make a 30-second short about our new release. Use the letterbox frame.

To use it from any other folder, or with only `fishcut.app` installed, connect the agent once: click 「연결」 next to it in the app's settings under 「외부 에이전트 연결」, or run `./fishcut external-agents connect claude-code` (`./fishcut external-agents` lists the agents it knows).

The agent starts from the [fishcut skill](.agents/skills/fishcut/SKILL.md). It proposes the message first and waits for you to approve the script before it makes the voice and the cut. The CLI holds it to that: `speech synthesize`, `export` and `publish upload` stop until the approvals they need are on record.

fishcut also has a built-in agent, based on Pi. Connect a model in the app's settings under 「모델과 연결」: sign in with your ChatGPT, GitHub Copilot, Grok, Kimi or Meta subscription, add an API key as a separate connection, or pick a local server such as Ollama. ChatGPT subscription and OpenAI API connections can coexist. Models you already set up in Pi are there too, except through a Claude sign-in: Anthropic does not let other apps use one. Then run `./fishcut` with no arguments, or open the AI panel in the editor.

## Every edit is a command

The editor, the CLI and the built-in agent send the same JSON commands to one local daemon.

```sh
P=~/.fishcut/projects/261222-my-first-short    # `create` prints this path

./fishcut apply  --project $P \
  '{"type":"text.insert_combo","params":{"combo_id":"combo.headline","at_us":0}}'
./fishcut show   --project $P                  # the revision, and who made the last edit
./fishcut undo   --project $P                  # takes back the newest edit, yours or the agent's
./fishcut stage status --project $P            # what still waits for you before an export
```

A JSON array is a batch. It applies completely or not at all, and it is one undo entry. `./fishcut commands` lists every command with its parameters.

`./fishcut export` renders the MP4 once the draft is checked and approved. You can export from the editor at any time.

## What you can do

- **Cut to the voice.** Narration is timed word by word, so captions and cuts can start on a spoken word.
- **See who changed what.** Every history entry records whether you, an agent or the system made the edit.
- **Start from a format.** Frames set the layout and script styles set the writing. Both are JSON files. `./fishcut templates list` shows them.
- **Open CapCut drafts.** fishcut reads plain-text drafts from CapCut (international), keeps the fields it does not know, and tells you what it could not render. It does not open encrypted drafts. See the [support table](docs/capcut/feature-table.md).
- **Learn from a reference.** Break a video down into cuts, transcript, music and sound effects, and keep the notes in your project.
- **Bring your own generators.** Local voices work without an account. Paid voices and models are providers you add, and the app asks first when you pick a paid API on a generation screen.
- **Publish when you say so.** Connect YouTube, Instagram or TikTok. In the app, a person presses the final button. From the CLI, an upload needs the approval hash of the video and settings that were reviewed.

## How it works

```mermaid
flowchart LR
    you([You]) --> editor[Editor]
    agent([Your agent]) --> cli[CLI]
    editor --> daemon[One local daemon]
    cli --> daemon
    pi([Built-in agent]) --> daemon
    daemon --> doc[(One document<br/>One undo history)]
    doc --> compositor[One compositor]
    compositor --> preview[Preview]
    compositor --> mp4[MP4]
```

The preview and the export are drawn by the same compositor. Projects, voices and tokens stay on your Mac, and editing and rendering work without any outside service. The [architecture document](docs/architecture.md) explains each part.

## Status

fishcut is a development preview.

- It runs on macOS with Apple Silicon.
- The editor screens are in Korean. The CLI help is in English, and the agent replies in your language when you ask it to.
- CapCut support is still growing. Resources that fishcut cannot find in your local CapCut cache are reported, not replaced.
- There is no packaged app to download yet. You build it from this source.
- Day-to-day development happens in a private repository, and this one receives reviewed copies of it. Development will move here as the project matures.

## Documentation

The documents are written in Korean.

| Document | What it covers |
|---|---|
| [User guide](docs/user-guide.md) | Phone access, templates, voices and languages, where files go, the command table |
| [CLI](apps/cli/README.md) | Every command and option |
| [Production workflow](.agents/skills/fishcut/references/WORKFLOW.md) | How an agent makes a video, and where it stops for you |
| [Architecture](docs/architecture.md) | The document, commands, history, planner and compositor |
| [CapCut support](docs/capcut/feature-table.md) | What opens, what renders and what does not |
| [Document map](docs/document-map.md) | Which document owns which fact |

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) first. Before you open a pull request, run `bash scripts/check.sh && ./fishcut check`.

## License

The code and documents are [Apache-2.0](LICENSE).

- Bundled fonts, icons and logos, and the packages, programs and models that fishcut installs keep their own licenses. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists them. FFmpeg runs as a separate program under the GPL.
- Product logos are trademarks of their owners and are not covered by this license.
- Sound effects and music are not in this repository. Check the terms of each file before you publish a video with it.

CapCut, YouTube, Instagram and TikTok are trademarks of their owners. fishcut is not affiliated with or endorsed by them.
