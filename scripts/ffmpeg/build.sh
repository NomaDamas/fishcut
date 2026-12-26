#!/usr/bin/env bash
# Builds the pinned ffmpeg and ffprobe that fishcut.app carries and development uses (#1114), from the sources
# pinned in packages/core/ffmpeg/pin.json (version, URL, sha256 and configure flags of FFmpeg and each library it
# links). macOS arm64 only. Every library is linked statically, so the two programs need only macOS system
# libraries and frameworks. libx264 and libx265 are GPL, so the build is GPL (--enable-gpl).
#
#   scripts/ffmpeg/build.sh id          the build id: <ffmpeg version>-<first 12 hex of sha256(pin.json + this file)>
#   scripts/ffmpeg/build.sh dir         the build folder for that id (bin/ffmpeg, bin/ffprobe, licenses/, build-info.json)
#   scripts/ffmpeg/build.sh fetch       download every pinned source into its own new folder and check its sha256
#   scripts/ffmpeg/build.sh build       fetch, then build into the build folder (does nothing when it is already there)
#   scripts/ffmpeg/build.sh bundle OUT  write the corresponding source bundle (every source tarball, this script,
#                                       pin.json, the license texts) to OUT (.tar.gz) for a release
#
# Downloads and builds live outside the checkout in $FISHCUT_FFMPEG_CACHE (default ~/.cache/fishcut/ffmpeg), so every
# worktree of one machine shares one build. The build itself runs in a new private folder (mktemp -d: random name,
# mode 700, owned by the person building), removed when the script ends, so another user of the machine cannot
# make it first, point it elsewhere with a symlink or change what is built. The source bundle carries its sources
# in the cache layout: unpack it and run
#   FISHCUT_FFMPEG_CACHE="$PWD/cache" bash scripts/ffmpeg/build.sh build
# to rebuild the same programs offline. Build tools: Xcode's clang and SDK, make, cmake, meson, ninja and pkg-config
# (Homebrew). Nothing is installed by this script.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=$(cd "$here/../.." && pwd)
pin="$root/packages/core/ffmpeg/pin.json"
self="$here/build.sh"
cache=${FISHCUT_FFMPEG_CACHE:-$HOME/.cache/fishcut/ffmpeg}

die() {
	echo "ffmpeg build: $*" >&2
	exit 1
}

# One value of pin.json by key path (plutil ships with macOS): `get ffmpeg.version`, `get libraries.0.url`.
get() { plutil -extract "$1" raw -o - "$pin"; }
# The items of a string array as lines.
items() {
	local n i
	n=$(get "$1")
	for ((i = 0; i < n; i++)); do get "$1.$i"; done
}

build_id() {
	local hash
	hash=$(cat "$pin" "$self" | shasum -a 256 | cut -c1-12)
	echo "$(get ffmpeg.version)-$hash"
}

# The sources in build order: FFmpeg last. Each is a pin.json key path.
sources() {
	local n i
	n=$(get libraries)
	for ((i = 0; i < n; i++)); do echo "libraries.$i"; done
	echo ffmpeg
}

# Where a source's tarball lives: its own folder, named by the name and the start of its sha256.
source_file() {
	local key=$1 url
	url=$(get "$key.url")
	echo "$cache/sources/$(get "$key.name")-$(get "$key.sha256" | cut -c1-12)/$(basename "$url")"
}

fetch_one() {
	local key=$1 file url want got dir
	file=$(source_file "$key")
	url=$(get "$key.url")
	want=$(get "$key.sha256")
	dir=$(dirname "$file")
	if [ -f "$file" ]; then
		got=$(shasum -a 256 "$file" | cut -d' ' -f1)
		[ "$got" = "$want" ] || die "$file has sha256 $got, pin.json says $want; remove that folder and fetch again"
		return
	fi
	# a new, empty folder for every download
	[ -e "$dir" ] && die "$dir exists without $(basename "$file"); remove it and fetch again"
	mkdir -p "$(dirname "$dir")"
	mkdir "$dir"
	echo "fetch $(get "$key.name") $url"
	curl -fsSL --proto '=https' --retry 3 --max-time 1800 -o "$file.part" "$url"
	got=$(shasum -a 256 "$file.part" | cut -d' ' -f1)
	[ "$got" = "$want" ] || die "$url has sha256 $got, pin.json says $want"
	mv "$file.part" "$file"
}

fetch() {
	local key
	for key in $(sources); do fetch_one "$key"; done
}

need_tools() {
	local tool missing=()
	for tool in xcrun make cmake meson ninja pkg-config tar shasum plutil codesign otool; do
		command -v "$tool" >/dev/null || missing+=("$tool")
	done
	[ ${#missing[@]} -eq 0 ] || die "missing build tools: ${missing[*]} (cmake, meson, ninja, pkg-config: brew install cmake meson ninja pkgconf)"
	[ "$(uname -s)-$(uname -m)" = "Darwin-arm64" ] || die "builds on macOS arm64 only"
}

# A new folder only this user can reach, printed with symlinks resolved. mktemp -d makes it with a random name and
# mode 700; the checks refuse anything else (a folder made by someone else, other modes, a symlink).
private_dir() {
	local dir
	dir=$(mktemp -d "${TMPDIR:-/tmp}/fishcut-ffmpeg.XXXXXXXX") || die "mktemp -d failed"
	[ -d "$dir" ] && [ ! -L "$dir" ] || die "$dir is not a plain folder"
	[ "$(stat -f %u "$dir")" = "$(id -u)" ] || die "$dir is not owned by $(id -un)"
	[ "$(stat -f %Lp "$dir")" = 700 ] || die "$dir is not mode 700"
	(cd "$dir" && pwd -P)
}

# Unpacks a source tarball into $work/src and prints the folder it made.
unpack() {
	local key=$1 file dest top
	file=$(source_file "$key")
	dest="$work/src/$(get "$key.name")"
	mkdir -p "$dest"
	tar -xf "$file" -C "$dest"
	top=$(find "$dest" -mindepth 1 -maxdepth 1 -type d | head -1)
	[ -n "$top" ] || die "$file unpacked to nothing"
	echo "$top"
}

build_lib() {
	local key=$1 kind src flags=()
	kind=$(get "$key.build")
	src=$(unpack "$key")
	while IFS= read -r f; do flags+=("$f"); done < <(items "$key.configure")
	echo "build $(get "$key.name") $(get "$key.version") ($kind)"
	case "$kind" in
	x264)
		(cd "$src" && ./configure --prefix="$prefix" "${flags[@]}" --extra-cflags="$cflags" --extra-ldflags="$ldflags" &&
			make -j"$jobs" && make install-lib-static)
		;;
	libvpx)
		# libvpx keeps its configure line in the library (vpx_codec_build_config), so it is configured with the same
		# fixed prefix as FFmpeg and told the real folder only through make's PREFIX (vpx.pc) and DIST_DIR (install)
		(cd "$src" && CC="$cc" CXX="$cxx" CFLAGS="$cflags" CXXFLAGS="$cflags" LDFLAGS="$ldflags" ./configure --prefix=/fishcut-ffmpeg "${flags[@]}" &&
			make -j"$jobs" PREFIX="$prefix" DIST_DIR="$prefix" && make install PREFIX="$prefix" DIST_DIR="$prefix")
		;;
	autotools)
		(cd "$src" && ./configure --prefix="$prefix" --build=aarch64-apple-darwin --host=aarch64-apple-darwin "${flags[@]}" \
			CC="$cc" CFLAGS="$cflags" LDFLAGS="$ldflags" && make -j"$jobs" && make install)
		;;
	cmake)
		cmake -S "$src/$(get "$key.source_dir")" -B "$src/_build" -G Ninja -DCMAKE_INSTALL_PREFIX="$prefix" \
			-DCMAKE_C_COMPILER="$cc" -DCMAKE_CXX_COMPILER="$cxx" -DCMAKE_OSX_ARCHITECTURES=arm64 \
			-DCMAKE_OSX_DEPLOYMENT_TARGET="$macos_min" -DCMAKE_OSX_SYSROOT="$sdk" \
			-DCMAKE_C_FLAGS="$prefix_map" -DCMAKE_CXX_FLAGS="$prefix_map" "${flags[@]}"
		cmake --build "$src/_build" -j "$jobs"
		cmake --install "$src/_build"
		;;
	meson)
		(cd "$src" && CC="$cc" CFLAGS="$cflags" LDFLAGS="$ldflags" meson setup _build --prefix="$prefix" --libdir=lib "${flags[@]}" &&
			ninja -C _build -j "$jobs" && ninja -C _build install)
		;;
	*) die "pin.json $key.build: unknown build kind $kind" ;;
	esac
}

copy_licenses() {
	local key=$1 name src f
	name=$(get "$key.name")
	src="$work/src/$name"
	src=$(find "$src" -mindepth 1 -maxdepth 1 -type d | head -1)
	mkdir -p "$out/licenses/$name"
	while IFS= read -r f; do
		[ -f "$src/$f" ] || die "$name has no $f (pin.json $key.license_files)"
		cp "$src/$f" "$out/licenses/$name/$(basename "$f")"
	done < <(items "$key.license_files")
}

# Writes build-info.json: what was built from what, with which toolchain.
build_info() {
	local key first=1
	{
		printf '{\n\t"id": "%s",\n' "$id"
		printf '\t"pin_sha256": "%s",\n' "$(shasum -a 256 "$pin" | cut -d' ' -f1)"
		printf '\t"script_sha256": "%s",\n' "$(shasum -a 256 "$self" | cut -d' ' -f1)"
		printf '\t"ffmpeg": "%s",\n' "$("$out/bin/ffmpeg" -hide_banner -version | head -1 | sed 's/"/\\"/g')"
		printf '\t"compiler": "%s",\n' "$("$cc" --version | head -1 | sed 's/"/\\"/g')"
		printf '\t"sdk": "%s",\n' "$(xcrun --sdk macosx --show-sdk-version)"
		printf '\t"macos_min": "%s",\n' "$macos_min"
		printf '\t"sources": [\n'
		for key in $(sources); do
			[ $first -eq 1 ] || printf ',\n'
			first=0
			printf '\t\t{"name": "%s", "version": "%s", "license": "%s", "sha256": "%s"}' \
				"$(get "$key.name")" "$(get "$key.version")" "$(get "$key.license")" "$(get "$key.sha256")"
		done
		printf '\n\t]\n}\n'
	} >"$out/build-info.json"
}

# The programs may link only macOS itself: a library from Homebrew or the build folder would be missing on the
# person's Mac.
check_links() {
	local bin lib
	for bin in "$out"/bin/*; do
		while IFS= read -r lib; do
			case "$lib" in
			/usr/lib/* | /System/Library/*) ;;
			*) die "$(basename "$bin") links $lib, outside macOS" ;;
			esac
		done < <(otool -L "$bin" | tail -n +2 | awk '{print $1}')
	done
}

build() {
	need_tools
	id=$(build_id)
	local final="$cache/builds/$id"
	if [ -x "$final/bin/ffmpeg" ] && [ -x "$final/bin/ffprobe" ]; then
		echo "$final"
		return
	fi
	fetch
	work=$(private_dir)
	trap 'rm -rf "$work"' EXIT
	out="$cache/builds/$id.partial"
	prefix="$work/prefix"
	rm -rf "$out"
	mkdir -p "$work/src" "$prefix" "$out/bin"

	macos_min=$(get target.macos_min)
	sdk=$(xcrun --sdk macosx --show-sdk-path)
	cc=$(xcrun -f clang)
	cxx=$(xcrun -f clang++)
	jobs=$(sysctl -n hw.ncpu)
	# The private folder's random path stays out of the programs: the libraries map it to /fishcut-ffmpeg, and FFmpeg
	# (which prints its configure line in `ffmpeg -version`) is configured with no path into it (ffmpeg_flags below).
	base_flags="-arch arm64 -mmacosx-version-min=$macos_min -isysroot $sdk"
	prefix_map="-ffile-prefix-map=$work=/fishcut-ffmpeg"
	cflags="$base_flags -O2 $prefix_map -I$prefix/include"
	ldflags="$base_flags -L$prefix/lib"
	# only the libraries built here: nothing from Homebrew or the person's environment
	unset CPATH C_INCLUDE_PATH CPLUS_INCLUDE_PATH LIBRARY_PATH PKG_CONFIG_PATH CFLAGS CXXFLAGS CPPFLAGS LDFLAGS
	export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
	export MACOSX_DEPLOYMENT_TARGET="$macos_min"
	# Xcode's clang called by path finds the SDK only through SDKROOT (FFmpeg's host compiler checks get no -isysroot)
	export SDKROOT="$sdk"
	export SOURCE_DATE_EPOCH=0

	local key flags=()
	for key in $(sources); do
		[ "$key" = ffmpeg ] && continue
		build_lib "$key"
	done

	local src
	src=$(unpack ffmpeg)
	while IFS= read -r f; do flags+=("$f"); done < <(items ffmpeg.configure)
	echo "build FFmpeg $(get ffmpeg.version)"
	# FFmpeg builds in its source folder $work/src/FFmpeg/<top>, so ../../../prefix is $prefix without naming $work.
	# Not installed: the prefix only names the data folder FFmpeg would look in, and the stripped programs are in $src.
	local ffmpeg_cflags="$base_flags -O2 -I../../../prefix/include" ffmpeg_ldflags="$base_flags -L../../../prefix/lib"
	[ "$(cd "$src/../../../prefix" && pwd -P)" = "$prefix" ] || die "FFmpeg source is not 3 folders below $work"
	(cd "$src" && ./configure --prefix=/fishcut-ffmpeg --cc="$cc" --cxx="$cxx" --arch=arm64 --target-os=darwin \
		--pkg-config=pkg-config --pkg-config-flags=--static \
		--extra-cflags="$ffmpeg_cflags" --extra-ldflags="$ffmpeg_ldflags" "${flags[@]}" &&
		make -j"$jobs")
	cp "$src/ffmpeg" "$src/ffprobe" "$out/bin/"
	check_links
	for key in $(sources); do copy_licenses "$key"; done
	"$out/bin/ffmpeg" -hide_banner -buildconf >"$out/buildconf.txt"
	"$out/bin/ffmpeg" -hide_banner -version >"$out/version.txt"
	build_info
	rm -rf "$final"
	mv "$out" "$final"
	echo "$final"
}

# The corresponding source of one build (GPL section 3): every pinned source tarball, this script and pin.json in the
# checkout's layout, and the license texts.
bundle() {
	local dest=${1:-}
	[ -n "$dest" ] || die "usage: build.sh bundle OUT.tar.gz"
	case "$dest" in /*) ;; *) dest="$PWD/$dest" ;; esac
	fetch
	id=$(build_id)
	local name="fishcut-ffmpeg-$id" tmp key file
	tmp=$(mktemp -d)
	mkdir -p "$tmp/$name/scripts/ffmpeg" "$tmp/$name/packages/core/ffmpeg"
	cp "$self" "$tmp/$name/scripts/ffmpeg/build.sh"
	cp "$pin" "$tmp/$name/packages/core/ffmpeg/pin.json"
	for key in $(sources); do
		file=$(source_file "$key")
		mkdir -p "$tmp/$name/cache/sources/$(basename "$(dirname "$file")")"
		cp "$file" "$tmp/$name/cache/sources/$(basename "$(dirname "$file")")/"
	done
	cat >"$tmp/$name/README.txt" <<EOF
Corresponding source of the ffmpeg and ffprobe programs in fishcut.app (build $id).

cache/sources/   the source tarballs of FFmpeg and every library linked into the programs, as downloaded from the
                 URLs in packages/core/ffmpeg/pin.json (sha256 listed there)
scripts/ffmpeg/build.sh   the script that built the programs; pin.json holds the versions and configure flags

Rebuild on macOS arm64 with Xcode, cmake, meson, ninja and pkg-config:
  FISHCUT_FFMPEG_CACHE="\$PWD/cache" bash scripts/ffmpeg/build.sh build

FFmpeg is licensed under the GNU GPL version 2 or later in this configuration (it links libx264 and libx265);
the license texts are in each source tarball and in fishcut.app under Contents/Resources/fishcut/ffmpeg/licenses.
EOF
	mkdir -p "$(dirname "$dest")"
	COPYFILE_DISABLE=1 tar -czf "$dest" -C "$tmp" "$name"
	rm -rf "$tmp"
	echo "$dest"
}

# sourced (by the tests): define the functions only
[ "${BASH_SOURCE[0]}" = "$0" ] || return 0

case "${1:-}" in
id) build_id ;;
dir) echo "$cache/builds/$(build_id)" ;;
fetch) fetch ;;
build) build ;;
bundle) bundle "${2:-}" ;;
*)
	sed -n '2,21p' "$self" | sed 's/^# \{0,1\}//'
	[ -n "${1:-}" ] && exit 2
	exit 0
	;;
esac
