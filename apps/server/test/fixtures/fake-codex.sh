#!/bin/sh
# A stand-in for the `codex` CLI in codex-image.test.ts: records its arguments, then acts as the mode file says. Like
# the real CLI it prints the session id in its header (stderr) and its image tool stores the picture under
# $CODEX_HOME/generated_images/<session id>/.
dir="$FAKE_CODEX_DIR"
echo "$@" > "$dir/args"
cat > /dev/null
mode=$(cat "$dir/mode")
sess="01a20000-0000-7000-8000-000000000001"
out="$CODEX_HOME/generated_images/$sess"
echo "session id: $sess" >&2
case "$mode" in
ok) mkdir -p "$out"; cp "$dir/image.png" "$out/exec-1.png" ;;
text) mkdir -p "$out"; echo "not an image" > "$out/exec-1.png" ;;
nofile) ;;
symlink) mkdir -p "$out"; ln -s "$dir/image.png" "$out/exec-1.png" ;;
junk) mkdir -p "$out"; cp "$dir/image.png" "$out/exec-1.png"; echo "TRAILING-JUNK-MARKER" >> "$out/exec-1.png" ;;
header) mkdir -p "$out"; printf '\211PNG\r\n\032\n' > "$out/exec-1.png" ;;
forge) mkdir -p "$out"; cp "$dir/image.png" "$out/exec-1.png"; echo "session id: 01a20000-0000-7000-8000-0000000000ff" ;;
fail) echo "codex login required" >&2; exit 3 ;;
esac
