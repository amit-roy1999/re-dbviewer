#!/bin/sh
# Turn Tauri's Linux bundles into the stable-named release assets install.sh downloads.
#   scripts/package-linux.sh <bundle-dir> <version> <out-dir>
# <bundle-dir> is src-tauri/target/release/bundle (contains deb/ rpm/ appimage/).
# Produces in <out-dir>:  re-dbviewer-<ver>-linux-x86_64.{deb,rpm,AppImage,tar.gz} + SHA256SUMS
# Used by .github/workflows/release.yml and by local install tests, so both take the same path.
set -eu

[ $# -eq 3 ] || { echo "usage: $0 <bundle-dir> <version> <out-dir>" >&2; exit 2; }
BUNDLE=$1
VER=$2
OUT=$3
APP=re-dbviewer
PFX="$APP-$VER-linux-x86_64"

one() { # one <dir> <suffix> -> the single *<suffix> file in <dir>, or fail
  found=""; n=0
  for f in "$1"/*"$2"; do [ -f "$f" ] && { found=$f; n=$((n + 1)); }; done
  [ "$n" -eq 1 ] || { echo "expected exactly one *$2 in $1, found $n" >&2; exit 1; }
  printf '%s\n' "$found"
}

DEB=$(one "$BUNDLE/deb" '.deb')
RPM=$(one "$BUNDLE/rpm" '.rpm')
APPIMG=$(one "$BUNDLE/appimage" '.AppImage')

mkdir -p "$OUT"
cp "$DEB" "$OUT/$PFX.deb"
cp "$RPM" "$OUT/$PFX.rpm"
cp "$APPIMG" "$OUT/$PFX.AppImage"

# Root-relative tarball (usr/bin/..., usr/share/...) taken from the .deb payload; Arch's PKGBUILD and
# the AppImage fallback (icon + desktop entry) both read it.
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
trap 'exit 130' INT TERM HUP
for member in data.tar.gz data.tar.xz data.tar.zst; do
  if ar t "$DEB" | grep -qx "$member"; then
    case $member in
      *.gz) ar p "$DEB" "$member" | tar -xz -C "$STAGE" ;;
      *.xz) ar p "$DEB" "$member" | tar -xJ -C "$STAGE" ;;
      *.zst) ar p "$DEB" "$member" | zstd -dc | tar -x -C "$STAGE" ;;
    esac
    break
  fi
done
[ -x "$STAGE/usr/bin/$APP" ] || { echo "no usr/bin/$APP in $DEB" >&2; exit 1; }
if command -v objdump >/dev/null 2>&1; then
  echo "minimum glibc of $APP: $(objdump -T "$STAGE/usr/bin/$APP" | grep -o 'GLIBC_[0-9.]*' | sort -Vu | tail -n 1)"
fi
tar -C "$STAGE" --owner=0 --group=0 --numeric-owner -czf "$OUT/$PFX.tar.gz" usr

(cd "$OUT" && sha256sum "$PFX.deb" "$PFX.rpm" "$PFX.AppImage" "$PFX.tar.gz" > SHA256SUMS)
echo "wrote $OUT:"
ls -l "$OUT"
