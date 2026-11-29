#!/bin/sh
# re-dbviewer installer for Linux (x86_64).
#
#   curl -fsSL https://raw.githubusercontent.com/amit-roy1999/re-dbviewer/main/install.sh | sh
#   curl -fsSL .../install.sh | sh -s -- --uninstall
#
# Detects the distro and installs the prebuilt release as a native package, so it shows up in your
# package manager and can be removed there:  Arch (pacman) · Debian/Ubuntu (apt) · Fedora/RHEL (dnf)
# · openSUSE (zypper) · everything else: portable AppImage under ~/.local.
# All logic lives in main(), called on the last line, so a truncated download never half-runs.
set -eu

REPO="amit-roy1999/re-dbviewer"
APP="re-dbviewer"
APPID="com.amit.re-dbviewer"
TMP=""

say() { printf '==> %s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

cleanup() {
  [ -n "$TMP" ] && [ -d "$TMP" ] && rm -rf "$TMP"
  return 0
}

usage() {
  cat <<EOF
re-dbviewer installer

Usage: install.sh [options]
  --version X.Y.Z   install this release (default: latest)
  --uninstall       remove re-dbviewer (package or AppImage, whichever is installed)
  --purge-data      with --uninstall: also delete saved connections/settings
  --appimage        force the portable AppImage install (no package manager)
  --dry-run         print what would happen, change nothing
  -h, --help        this text

Environment: REDBV_BASE_URL overrides the download base (testing; needs --version).
EOF
}

fetch() { # fetch <url> <dest>
  if have curl; then curl -fsSL --retry 3 -o "$2" "$1"
  elif have wget; then wget -q -O "$2" "$1"
  else die "need curl or wget"; fi
}

fetch_stdout() { # fetch_stdout <url>
  if have curl; then curl -fsSL --retry 3 "$1"
  elif have wget; then wget -q -O - "$1"
  else die "need curl or wget"; fi
}

detect_family() {
  ids=""
  if [ -r /etc/os-release ]; then
    # shellcheck disable=SC1091
    ids=$(. /etc/os-release; printf '%s %s' "${ID:-}" "${ID_LIKE:-}")
    # RHEL clones before 10 (Rocky/Alma/CentOS Stream 9) have no webkit2gtk-4.1: use the self-contained AppImage.
    # shellcheck disable=SC1091
    osid=$(. /etc/os-release; printf '%s' "${ID:-}")
    # shellcheck disable=SC1091
    osver=$(. /etc/os-release; printf '%s' "${VERSION_ID:-0}")
    case $osid in
      rhel|rocky|almalinux|centos|ol) [ "${osver%%.*}" -ge 10 ] 2>/dev/null || { printf 'other\n'; return; } ;;
    esac
  fi
  case " $ids " in
    *" arch "*|*" manjaro "*|*" endeavouros "*|*" cachyos "*|*" omarchy "*) fam=arch ;;
    *" debian "*|*" ubuntu "*) fam=debian ;;
    *" rhel "*|*" fedora "*|*" centos "*) fam=rhel ;;
    *" suse "*|*" opensuse "*|*" sles "*) fam=suse ;;
    *)
      if have pacman; then fam=arch
      elif have apt-get; then fam=debian
      elif have dnf || have yum; then fam=rhel
      elif have zypper; then fam=suse
      else fam=other; fi ;;
  esac
  # A family only counts if its package tool is really there.
  case $fam in
    arch) have pacman || fam=other ;;
    debian) have apt-get || fam=other ;;
    rhel) have dnf || have yum || fam=other ;;
    suse) have zypper || fam=other ;;
  esac
  printf '%s\n' "$fam"
}

# GitHub's /releases/latest skips drafts and may point at an older release without Linux assets, so the
# version is read from the checksum file of whatever release is "latest" (no API call, no rate limit).
latest_version() {
  sums=$(fetch_stdout "https://github.com/$REPO/releases/latest/download/SHA256SUMS") || sums=""
  v=$(printf '%s\n' "$sums" | sed -n 's/.*re-dbviewer-\([0-9A-Za-z.+~-]*\)-linux-x86_64\..*/\1/p' | head -n 1)
  [ -n "$v" ] || die "the latest release has no Linux installer assets (yet); use --version X.Y.Z (see https://github.com/$REPO/releases)"
  printf '%s\n' "$v"
}

# Single-quote a string for safe use inside a generated shell script.
sq() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

sha256_of() {
  if have sha256sum; then sha256sum "$1" | cut -d' ' -f1
  elif have shasum; then shasum -a 256 "$1" | cut -d' ' -f1
  else die "need sha256sum or shasum to verify the download"; fi
}

download_verified() { # download_verified <name> ; needs $BASE, $TMP
  name=$1
  fetch "$BASE/$name" "$TMP/$name" || die "download failed: $BASE/$name"
  [ -f "$TMP/SHA256SUMS" ] || fetch "$BASE/SHA256SUMS" "$TMP/SHA256SUMS" || die "download failed: $BASE/SHA256SUMS"
  pat=$(printf '%s' "$name" | sed 's/[.[\*^$/]/\\&/g')
  want=$(sed -n "s/^\([0-9a-fA-F]\{64\}\)  *\*\{0,1\}$pat\$/\1/p" "$TMP/SHA256SUMS" | head -n 1)
  [ -n "$want" ] || die "no checksum for $name in SHA256SUMS"
  got=$(sha256_of "$TMP/$name")
  [ "$want" = "$got" ] || die "checksum mismatch for $name (expected $want, got $got) — aborting, nothing was installed"
}

need_root_tool() {
  SUDO=""
  if [ "$(id -u)" -ne 0 ]; then
    if have sudo; then SUDO="sudo"
    elif have doas; then SUDO="doas"
    else die "need root: install sudo (or doas) or run as root"; fi
  fi
}

run() { # run <cmd...> — honours --dry-run
  if [ "$DRY" = 1 ]; then printf '[dry-run] %s\n' "$*"; else "$@"; fi
}

# ---- install paths ---------------------------------------------------------------------------

appimage_paths() {
  APPDIR="${XDG_DATA_HOME:-$HOME/.local/share}/$APP"
  BINDIR="$HOME/.local/bin"
  DESKTOP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
  ICON_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor"
}

install_appimage() {
  appimage_paths
  if have ldd && ldd --version 2>&1 | grep -qi musl; then
    die "this system uses musl libc (e.g. Alpine); the AppImage needs glibc. Use a glibc distro, or build from source: https://github.com/$REPO"
  fi
  say "Installing the portable AppImage under $APPDIR"
  [ "$DRY" = 1 ] && { say "would download $PFX.AppImage and $PFX.tar.gz, then create $BINDIR/$APP and a desktop entry"; return; }
  download_verified "$PFX.AppImage"
  download_verified "$PFX.tar.gz"
  mkdir -p "$APPDIR" "$BINDIR" "$DESKTOP_DIR"
  cp "$TMP/$PFX.AppImage" "$APPDIR/$APP.AppImage"
  chmod 755 "$APPDIR/$APP.AppImage"
  # Launcher: AppImages need FUSE 2; fall back to extract-and-run when it is missing.
  imgq=$(sq "$APPDIR/$APP.AppImage")
  cat > "$BINDIR/$APP" <<EOF
#!/bin/sh
img=$imgq
if [ ! -e /dev/fuse ] || ! command -v fusermount >/dev/null 2>&1; then
  export APPIMAGE_EXTRACT_AND_RUN=1
fi
exec "\$img" "\$@"
EOF
  chmod 755 "$BINDIR/$APP"
  mkdir -p "$TMP/x" && tar -xzf "$TMP/$PFX.tar.gz" -C "$TMP/x"
  if [ -d "$TMP/x/usr/share/icons/hicolor" ]; then
    mkdir -p "$ICON_DIR"
    cp -R "$TMP/x/usr/share/icons/hicolor/." "$ICON_DIR/"
  fi
  src=""
  for f in "$TMP"/x/usr/share/applications/*.desktop; do [ -f "$f" ] && { src=$f; break; }; done
  if [ -n "$src" ]; then
    execesc=$(printf '%s' "$BINDIR/$APP" | sed 's/[&|\\]/\\&/g')
    sed -e "s|^Exec=.*|Exec=\"$execesc\"|" -e "s|^TryExec=.*||" "$src" > "$DESKTOP_DIR/$APP.desktop"
  else
    printf '[Desktop Entry]\nType=Application\nName=re-dbviewer\nExec="%s"\nIcon=%s\nCategories=Development;Database;\n' "$BINDIR/$APP" "$APP" > "$DESKTOP_DIR/$APP.desktop"
  fi
  have update-desktop-database && update-desktop-database "$DESKTOP_DIR" >/dev/null 2>&1 || true
  case ":$PATH:" in *":$BINDIR:"*) ;; *) warn "$BINDIR is not on your PATH; add it, or start the app from your launcher" ;; esac
  say "Installed. Run: $APP    Remove with: install.sh --uninstall"
}

remove_appimage() {
  appimage_paths
  removed=0
  for f in "$APPDIR/$APP.AppImage" "$BINDIR/$APP" "$DESKTOP_DIR/$APP.desktop"; do
    if [ -e "$f" ]; then run rm -f "$f"; removed=1; fi
  done
  [ -d "$APPDIR" ] && run rmdir "$APPDIR" 2>/dev/null || true
  find "$ICON_DIR" -name "$APP.png" -o -name "$APP.svg" 2>/dev/null | while read -r f; do run rm -f "$f"; done
  have update-desktop-database && [ "$DRY" = 0 ] && update-desktop-database "$DESKTOP_DIR" >/dev/null 2>&1 || true
  [ "$removed" = 1 ] && say "Removed the AppImage install"
  return 0
}

install_arch() {
  say "Arch family: building a local pacman package (so pacman owns it)"
  [ "$(id -u)" -ne 0 ] || die "makepkg refuses to run as root; run this as your normal user (sudo is used when needed)"
  have makepkg || die "makepkg not found; run: sudo pacman -S --needed base-devel"
  have fakeroot || die "fakeroot not found; run: sudo pacman -S --needed base-devel"
  need_root_tool
  [ "$DRY" = 1 ] && { say "would download $PFX.tar.gz, write a PKGBUILD and run: makepkg -si --noconfirm"; return; }
  download_verified "$PFX.tar.gz"
  sum=$(sha256_of "$TMP/$PFX.tar.gz")
  mkdir -p "$TMP/build"
  cp "$TMP/$PFX.tar.gz" "$TMP/build/"
  pkgver=$(printf '%s' "$VER" | tr '-' '_')
  cat > "$TMP/build/PKGBUILD" <<EOF
# Maintainer: generated by install.sh (https://github.com/$REPO)
pkgname=$APP
pkgver=$pkgver
pkgrel=1
pkgdesc="Fast, low-resource database workbench (SQLite, PostgreSQL, MySQL, SQL Server, MongoDB, Redis, DuckDB, ClickHouse)"
arch=('x86_64')
url="https://github.com/$REPO"
license=('MIT')
depends=('webkit2gtk-4.1' 'gtk3' 'openssl' 'zlib' 'dbus')
options=('!strip' '!debug')
source=("$PFX.tar.gz")
sha256sums=('$sum')

package() {
  cp -a "\$srcdir/usr" "\$pkgdir/usr"
  chmod 755 "\$pkgdir/usr/bin/$APP"
}
EOF
  (cd "$TMP/build" && makepkg -si --noconfirm) || die "makepkg failed"
  say "Installed with pacman. Run: $APP    Remove with: sudo pacman -Rns $APP   (or install.sh --uninstall)"
}

install_debian() {
  say "Debian family: installing the .deb with apt"
  need_root_tool
  [ "$DRY" = 1 ] && { say "would download $PFX.deb and run: apt-get install -y ./$PFX.deb"; return; }
  download_verified "$PFX.deb"
  chmod 755 "$TMP"
  $SUDO apt-get install -y --allow-downgrades "$TMP/$PFX.deb" || die "apt-get install failed"
  say "Installed with apt. Run: $APP    Remove with: sudo apt-get remove $APP   (or install.sh --uninstall)"
}

install_rhel() {
  say "Fedora/RHEL family: installing the .rpm with dnf"
  need_root_tool
  [ "$DRY" = 1 ] && { say "would download $PFX.rpm and run: dnf install -y ./$PFX.rpm"; return; }
  download_verified "$PFX.rpm"
  chmod 755 "$TMP"
  if have dnf; then
    if rpm -q "$APP" >/dev/null 2>&1; then $SUDO dnf install -y "$TMP/$PFX.rpm" || $SUDO dnf downgrade -y "$TMP/$PFX.rpm"
    else $SUDO dnf install -y "$TMP/$PFX.rpm"; fi
  else $SUDO yum install -y "$TMP/$PFX.rpm"; fi || die "rpm install failed"
  say "Installed with dnf. Run: $APP    Remove with: sudo dnf remove $APP   (or install.sh --uninstall)"
}

install_suse() {
  say "openSUSE: installing the .rpm with zypper"
  need_root_tool
  [ "$DRY" = 1 ] && { say "would download $PFX.rpm and run: zypper install $PFX.rpm"; return; }
  download_verified "$PFX.rpm"
  chmod 755 "$TMP"
  $SUDO zypper --non-interactive install --oldpackage --allow-unsigned-rpm "$TMP/$PFX.rpm" || die "zypper install failed"
  say "Installed with zypper. Run: $APP    Remove with: sudo zypper remove $APP   (or install.sh --uninstall)"
}

# ---- uninstall -------------------------------------------------------------------------------

uninstall() {
  found=0
  if have pacman && pacman -Qi "$APP" >/dev/null 2>&1; then
    found=1; say "Removing the pacman package"; need_root_tool; run $SUDO pacman -Rns --noconfirm "$APP"
  fi
  if have dpkg && dpkg -s "$APP" >/dev/null 2>&1; then
    found=1; say "Removing the apt package"; need_root_tool; run $SUDO apt-get purge -y "$APP"
  fi
  if have rpm && rpm -q "$APP" >/dev/null 2>&1; then
    found=1; say "Removing the rpm package"; need_root_tool
    if have dnf; then run $SUDO dnf remove -y "$APP"
    elif have zypper; then run $SUDO zypper --non-interactive remove "$APP"
    else run $SUDO yum remove -y "$APP"; fi
  fi
  appimage_paths
  if [ -e "$APPDIR/$APP.AppImage" ] || [ -e "$BINDIR/$APP" ] || [ -e "$DESKTOP_DIR/$APP.desktop" ]; then
    found=1; remove_appimage
  fi
  [ "$found" = 1 ] || say "re-dbviewer is not installed (nothing to remove)"
  if [ "$PURGE" = 1 ]; then
    for d in "${XDG_DATA_HOME:-$HOME/.local/share}/$APPID" "${XDG_CONFIG_HOME:-$HOME/.config}/$APPID" "${XDG_CACHE_HOME:-$HOME/.cache}/$APPID"; do
      [ -e "$d" ] && { say "Deleting $d"; run rm -rf "$d"; }
    done
  else
    say "Your saved connections and settings were kept (use --uninstall --purge-data to delete them)."
  fi
}

# ---- main ------------------------------------------------------------------------------------

main() {
  VER=""; DO_UNINSTALL=0; PURGE=0; FORCE_APPIMAGE=0; DRY=0
  while [ $# -gt 0 ]; do
    case $1 in
      --version) [ $# -ge 2 ] || die "--version needs a value"; VER=${2#v}; shift ;;
      --version=*) VER=${1#--version=}; VER=${VER#v} ;;
      --uninstall) DO_UNINSTALL=1 ;;
      --purge-data) PURGE=1 ;;
      --appimage) FORCE_APPIMAGE=1 ;;
      --dry-run) DRY=1 ;;
      -h|--help) usage; exit 0 ;;
      *) usage >&2; die "unknown option: $1" ;;
    esac
    shift
  done

  [ "$(uname -s)" = "Linux" ] || die "this installer is for Linux; see https://github.com/$REPO/releases for other systems"
  [ -n "${HOME:-}" ] || die "HOME is not set"
  trap cleanup EXIT
  trap 'exit 130' INT TERM HUP

  if [ "$DO_UNINSTALL" = 1 ]; then uninstall; exit 0; fi

  case $(uname -m) in
    x86_64|amd64) ;;
    *) die "only x86_64 builds are published for now (this machine is $(uname -m)). Build from source: https://github.com/$REPO" ;;
  esac

  if [ -n "${REDBV_BASE_URL:-}" ]; then
    [ -n "$VER" ] || die "REDBV_BASE_URL needs --version"
    BASE=${REDBV_BASE_URL%/}
  else
    [ -n "$VER" ] || VER=$(latest_version)
    BASE="https://github.com/$REPO/releases/download/v$VER"
  fi
  case $VER in ''|*[!0-9A-Za-z.+~-]*) die "bad version: $VER" ;; esac
  PFX="$APP-$VER-linux-x86_64"

  fam=$(detect_family)
  [ "$FORCE_APPIMAGE" = 1 ] && fam=other
  say "re-dbviewer $VER · family: $fam"
  [ "$DRY" = 1 ] && say "(dry run: nothing will be changed)"

  TMP=$(mktemp -d)
  # Fail on a wrong/unpublished release before any large download.
  [ "$DRY" = 1 ] || fetch "$BASE/SHA256SUMS" "$TMP/SHA256SUMS" || die "could not download $BASE/SHA256SUMS (does release v$VER have the Linux installer assets?)"

  case $fam in
    arch) install_arch ;;
    debian) install_debian ;;
    rhel) install_rhel ;;
    suse) install_suse ;;
    *) install_appimage ;;
  esac

  # A portable install would shadow the package; remove it only after the new install succeeded.
  if [ "$fam" != other ]; then
    appimage_paths
    if [ -e "$APPDIR/$APP.AppImage" ]; then say "Removing the earlier AppImage install"; remove_appimage; fi
  fi
}

main "$@"
