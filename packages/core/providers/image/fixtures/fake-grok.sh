#!/bin/sh
# A stand-in for the `grok` CLI in image/grok.test.ts and apps/server/test/grok-image.test.ts. It never calls a model.
# It records how it was called, then acts as the files in $FAKE_GROK_DIR say:
#   mode    what a `grok -p ...` run does (the cases below); delete  what `grok sessions delete <id>` does
# Like the real CLI (1.0.98, measured 2026-12-03) it prints one JSON object on stdout with `sessionId`, keeps the
# picture at <home>/sessions/<working folder, URL-encoded>/<session id>/images/1.jpg and prints warnings on stderr.
# It refuses to run when its home is not inside the test folder, so a test that reaches the person's real ~/.grok
# fails instead of touching it.
dir="$FAKE_GROK_DIR"
[ -n "$dir" ] || { echo "fake grok: FAKE_GROK_DIR is not set" >&2; exit 98; }
home="${FAKE_GROK_HOME:-$HOME/.grok}"
case "$home" in
"$dir"/*) ;;
*) echo "fake grok: its home is outside the test folder" >&2; exit 99 ;;
esac
sess="01a20000-0000-7000-8000-000000000002"
if [ "$1" = "sessions" ] && [ "$2" = "delete" ]; then
	echo "$3" >> "$dir/deleted"
	case "$(cat "$dir/delete" 2>/dev/null)" in
	fail) echo "delete refused" >&2; exit 1 ;;
	hang) exec sleep 30 ;;
	esac
	rm -rf "$home"/sessions/*/"$3"
	echo "Deleted session $3"
	exit 0
fi
printf '%s\0' "$@" > "$dir/args"
pwd -P > "$dir/cwd"
echo run >> "$dir/runs"
cat > /dev/null
mode=$(cat "$dir/mode")
cwd=$(pwd -P)
enc=$(printf '%s' "$cwd" | sed 's|/|%2F|g')
base="$home/sessions/$enc/$sess"
say() {
	printf '{"text":"%s","result":"%s","stopReason":"end_turn","sessionId":"%s","session_id":"%s","cwd":"%s","num_turns":2,"total_cost_usd":0.08,"type":"result","subtype":"success","is_error":false,"duration_ms":1000}\n' "$1" "$1" "$2" "$2" "$cwd"
}
echo "warning: a Skill(...) deny rule in settings.json is ignored" >&2
case "$mode" in
ok)
	mkdir -p "$base/images"; cp "$dir/image.jpg" "$base/images/1.jpg"
	say "$base/images/1.jpg" "$sess" ;;
forge)
	other="01a20000-0000-7000-8000-0000000000ff"
	mkdir -p "$base/images" "$home/sessions/$enc/$other/images"
	cp "$dir/image.jpg" "$base/images/1.jpg"; cp "$dir/decoy.jpg" "$home/sessions/$enc/$other/images/1.jpg"
	say "session id: $other $home/sessions/$enc/$other/images/1.jpg" "$sess" ;;
toolcall)
	# the model wrote its tool call as text and drew nothing (real CLI, grok 1.0.104)
	mkdir -p "$base"; say "<tool_call>image_gen(prompt=a fish)</tool_call>" "$sess" ;;
toolcall-once)
	# the first run does that, the next one draws
	if [ "$(wc -l < "$dir/runs" | tr -d ' ')" = "1" ]; then
		mkdir -p "$base"; say "<tool_call>image_gen(prompt=a fish)</tool_call>" "$sess"
	else
		mkdir -p "$base/images"; cp "$dir/image.jpg" "$base/images/1.jpg"
		say "$base/images/1.jpg" "$sess"
	fi ;;
zdr)
	mkdir -p "$base"; echo "{}" > "$base/chat_history.jsonl"
	say "Video generation tools are unavailable under zero data retention (ZDR). To enable, turn off privacy mode." "$sess" ;;
emptyimages)
	mkdir -p "$base/images"; say "done" "$sess" ;;
two)
	mkdir -p "$base/images"; cp "$dir/image.jpg" "$base/images/1.jpg"; cp "$dir/decoy.jpg" "$base/images/2.jpg"
	say "two" "$sess" ;;
symlink)
	mkdir -p "$base/images"; ln -s "$dir/image.jpg" "$base/images/1.jpg"; say "link" "$sess" ;;
symdir)
	mkdir -p "$base" "$dir/outside"; cp "$dir/image.jpg" "$dir/outside/1.jpg"; ln -s "$dir/outside" "$base/images"
	say "dir" "$sess" ;;
subdir)
	mkdir -p "$base/images/sub"; cp "$dir/image.jpg" "$base/images/sub/1.jpg"; say "sub" "$sess" ;;
twofolders)
	for e in enc-a enc-b; do mkdir -p "$home/sessions/$e/$sess/images"; cp "$dir/image.jpg" "$home/sessions/$e/$sess/images/1.jpg"; done
	say "twice" "$sess" ;;
junk)
	mkdir -p "$base/images"; cp "$dir/image.jpg" "$base/images/1.jpg"; echo "TRAILING-JUNK-MARKER" >> "$base/images/1.jpg"
	say "junk" "$sess" ;;
badsig)
	mkdir -p "$base/images"; echo "not an image" > "$base/images/1.jpg"; say "text" "$sess" ;;
header)
	mkdir -p "$base/images"; printf '\377\330\377\340\000\020JFIF' > "$base/images/1.jpg"; say "header" "$sess" ;;
big)
	mkdir -p "$base/images"; { printf '\377\330\377'; head -c 21000000 /dev/zero; } > "$base/images/1.jpg"; say "big" "$sess" ;;
nosession)
	printf '{"text":"hello","type":"result","subtype":"success","is_error":false}\n' ;;
absent)
	say "no such session" "01a20000-0000-7000-8000-0000000000cc" ;;
exit3)
	echo "boom: network is down" >&2; exit 3 ;;
notjson)
	echo "hello, this is not json" ;;
unauth)
	echo "You are not authenticated. Run \`grok login\`." >&2; exit 1 ;;
signedout)
	echo "Error: Not signed in. To authenticate without a browser, run: grok login --device-code" >&2; exit 1 ;;
hang)
	exec sleep 30 ;;
esac
