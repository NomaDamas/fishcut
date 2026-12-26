#!/usr/bin/env bash
# The release step for the pinned ffmpeg (#1114): every fishcut.app release carries the corresponding source of the
# ffmpeg and ffprobe it ships (GPL section 3) and the script that built them.
#
#   bash scripts/ffmpeg/release-source.sh <tag> [--out DIR] [--upload]
#
# Writes to DIR (default: a new temp folder)
#   fishcut-ffmpeg-source-<build id>.tar.gz   scripts/ffmpeg/build.sh bundle: every source tarball, build.sh, pin.json
#   fishcut-ffmpeg-build.sh                   the build script on its own
#   fishcut-ffmpeg-build-info.json            the build-info.json of the build the app carries (when it is built)
# and prints them. Only with --upload does it attach them to the GitHub release <tag> (`gh release upload --clobber`);
# without it nothing leaves the machine. The release itself (tag, notes, app files) is made elsewhere.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
tag=""
out=""
upload=0
while [ $# -gt 0 ]; do
	case "$1" in
	--out)
		out=${2:?--out needs a folder}
		shift 2
		;;
	--upload)
		upload=1
		shift
		;;
	-h | --help)
		sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'
		exit 0
		;;
	-*)
		echo "release-source: unknown option $1" >&2
		exit 2
		;;
	*)
		tag=$1
		shift
		;;
	esac
done
[ -n "$tag" ] || {
	echo "usage: release-source.sh <tag> [--out DIR] [--upload]" >&2
	exit 2
}
[ -n "$out" ] || out=$(mktemp -d "${TMPDIR:-/tmp}/fishcut-ffmpeg-release.XXXXXX")
mkdir -p "$out"
out=$(cd "$out" && pwd)

id=$(bash "$here/build.sh" id)
bundle="$out/fishcut-ffmpeg-source-$id.tar.gz"
bash "$here/build.sh" bundle "$bundle" >/dev/null
cp "$here/build.sh" "$out/fishcut-ffmpeg-build.sh"
files=("$bundle" "$out/fishcut-ffmpeg-build.sh")
info="$(bash "$here/build.sh" dir)/build-info.json"
if [ -f "$info" ]; then
	cp "$info" "$out/fishcut-ffmpeg-build-info.json"
	files+=("$out/fishcut-ffmpeg-build-info.json")
fi
(cd "$out" && shasum -a 256 "${files[@]##*/}")

if [ "$upload" -eq 1 ]; then
	gh release upload "$tag" "${files[@]}" --clobber
	echo "release-source: attached ${#files[@]} files to release $tag"
else
	echo "release-source: not uploaded (pass --upload to attach them to release $tag)"
fi
