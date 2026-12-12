#!/bin/sh
# cheap-eyes installer for macOS and Linux. Node: the one on PATH when it is 22.21 or
# newer, else the current LTS from nodejs.org, checked against the release's
# SHASUMS256.txt, in the install folder (on musl Linux the x64 musl build, which needs
# libstdc++, libgcc and libatomic). Then cheap-eyes from npm into the same folder,
# and the server registered in the MCP clients found (src/clients.js of the package).
# No root, no PATH change, nothing outside the install folder but the client entries.
#
#   curl -fsSL https://raw.githubusercontent.com/st412m/cheap-eyes/main/install/install.sh | sh
#   sh install.sh                     install, or update when run again
#   sh install.sh --proxy URL         the same, and https_proxy = URL in the settings file
#                                     (a proxy for OpenRouter, where it refuses the network)
#   sh install.sh --read-roots DIR    the same, and DIR added to read_roots (the folders
#                                     the server may read; repeat for more folders)
#   sh install.sh --uninstall         remove the client entries and the install folder
#   sh install.sh --uninstall --purge also delete the state folder (results, stored key)
#   curl -fsSL .../install.sh | sh -s -- --proxy http://host:port
#
# CHEAP_EYES_INSTALL_SPEC: what npm installs (default cheap-eyes@latest; a .tgz works).
# Everything runs from main at the end, so a shell reading this from a pipe has the
# whole script before anything starts.

set -u

NODE_MIN_MAJOR=22
NODE_MIN_MINOR=21
DIST=https://nodejs.org/dist
SCRIPT_URL=https://raw.githubusercontent.com/st412m/cheap-eyes/main/install/install.sh
TMP=

say() {
  printf '%s\n' "$*"
}

fail() {
  printf 'cheap-eyes install: %s\n' "$*" >&2
  [ -n "$TMP" ] && rm -rf "$TMP"
  exit 1
}

fetch() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 2 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$2" "$1"
  else
    fail "neither curl nor wget is installed"
  fi
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d ' ' -f 1
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d ' ' -f 1
  else
    fail "neither sha256sum nor shasum is installed: the Node download cannot be checked"
  fi
}

# Prints the version of the Node binary $1 when it is new enough.
node_ok() {
  v=$("$1" -p 'process.versions.node' 2>/dev/null </dev/null) || return 1
  major=${v%%.*}
  rest=${v#*.}
  minor=${rest%%.*}
  case "$major$minor" in '' | *[!0-9]*) return 1 ;; esac
  if [ "$major" -gt "$NODE_MIN_MAJOR" ] || { [ "$major" -eq "$NODE_MIN_MAJOR" ] && [ "$minor" -ge "$NODE_MIN_MINOR" ]; }; then
    printf '%s\n' "$v"
    return 0
  fi
  return 1
}

detect_platform() {
  case $(uname -s) in
    Darwin) OS=darwin ;;
    Linux) OS=linux ;;
    *) fail "unsupported system $(uname -s); on Windows use install.ps1 or install.cmd" ;;
  esac
  case $(uname -m) in
    x86_64 | amd64) ARCH=x64 ;;
    arm64 | aarch64) ARCH=arm64 ;;
    *) fail "unsupported processor $(uname -m)" ;;
  esac
}

# The C library of this Linux: glibc or musl. glibc answers getconf GNU_LIBC_VERSION
# (musl's getconf does not know it); this comes first because a glibc system may also
# have the musl package, which installs /lib/ld-musl-*.so.1. On musl, ldd is the musl
# loader and its --version names musl; the loader file alone is the last resort.
libc_kind() {
  if getconf GNU_LIBC_VERSION >/dev/null 2>&1; then
    echo glibc
    return 0
  fi
  if ldd --version 2>&1 | grep -qi musl; then
    echo musl
    return 0
  fi
  for f in /lib/ld-musl-*.so.1; do
    if [ -e "$f" ]; then
      echo musl
      return 0
    fi
  done
  echo glibc
}

# The shared libraries the musl build of Node needs that are not on this system.
musl_libs_missing() {
  for lib in libstdc++.so.6 libgcc_s.so.1 libatomic.so.1; do
    have=
    for d in /lib /usr/lib /usr/local/lib; do
      [ -e "$d/$lib" ] && have=1
    done
    [ -n "$have" ] || printf '%s ' "$lib"
  done
}

MUSL_PACKAGES="apk add libstdc++ libatomic (libstdc++ brings libgcc)"

# Puts the current Node LTS into $DIR/node unless it is there already.
download_node() {
  suffix=
  if [ "$OS" = darwin ]; then
    key="osx-$ARCH-tar"
    ext=tar.gz
  else
    if [ "$(libc_kind)" = musl ]; then
      if [ "$ARCH" != x64 ]; then
        fail "this Linux uses musl libc (Alpine) on $ARCH, and nodejs.org builds Node for musl only on x64. Install Node $NODE_MIN_MAJOR.$NODE_MIN_MINOR or newer from your system packages (Alpine 3.22 or newer: apk add nodejs npm) and run this again, or use the Docker image (ghcr.io/st412m/cheap-eyes)."
      fi
      missing=$(musl_libs_missing)
      if [ -n "$missing" ]; then
        fail "the musl build of Node needs ${missing}which this system does not have. On Alpine: $MUSL_PACKAGES, then run this again. Or install Node $NODE_MIN_MAJOR.$NODE_MIN_MINOR or newer from the system packages (Alpine 3.22 or newer: apk add nodejs npm)."
      fi
      suffix=-musl
      say "musl libc found: using the musl build of Node"
    fi
    key="linux-$ARCH$suffix"
    # tar.xz when xz can be unpacked here (busybox tar does it with its own unxz), else
    # the tar.gz of the same release.
    if command -v xz >/dev/null 2>&1 || command -v unxz >/dev/null 2>&1; then ext=tar.xz; else ext=tar.gz; fi
  fi
  TMP=$(mktemp -d 2>/dev/null || mktemp -d -t cheap-eyes) || fail "cannot create a temporary folder"
  fetch "$DIST/index.json" "$TMP/index.json" || fail "cannot download $DIST/index.json"
  ver=$(grep '"lts":"' "$TMP/index.json" | grep "\"$key\"" | head -n 1 | sed 's/^.*"version":"\(v[0-9.]*\)".*$/\1/')
  case "$ver" in v[0-9]*) ;; *) fail "no LTS release of Node for $key in $DIST/index.json" ;; esac
  name="node-$ver-$OS-$ARCH$suffix"
  if [ -x "$DIR/node/bin/node" ] && [ "$("$DIR/node/bin/node" -p 'process.version' 2>/dev/null </dev/null)" = "$ver" ]; then
    say "Node $ver (the current LTS) is already in $DIR/node"
    rm -rf "$TMP"
    TMP=
    return 0
  fi
  say "Downloading Node $ver ($name.$ext) from nodejs.org"
  fetch "$DIST/$ver/$name.$ext" "$TMP/$name.$ext" || fail "cannot download $DIST/$ver/$name.$ext"
  fetch "$DIST/$ver/SHASUMS256.txt" "$TMP/SHASUMS256.txt" || fail "cannot download $DIST/$ver/SHASUMS256.txt"
  want=$(awk -v f="$name.$ext" '$2 == f { print $1 }' "$TMP/SHASUMS256.txt")
  [ -n "$want" ] || fail "SHASUMS256.txt of $ver lists no $name.$ext"
  got=$(sha256_of "$TMP/$name.$ext")
  [ "$want" = "$got" ] || fail "checksum mismatch for $name.$ext (SHASUMS256.txt: $want, download: $got); nothing was installed"
  say "Checksum OK (SHA-256 from $DIST/$ver/SHASUMS256.txt)"
  mkdir "$TMP/x" || fail "cannot create $TMP/x"
  if [ "$ext" = tar.xz ]; then
    tar -xJf "$TMP/$name.$ext" -C "$TMP/x" || fail "cannot unpack $name.$ext"
  else
    tar -xzf "$TMP/$name.$ext" -C "$TMP/x" || fail "cannot unpack $name.$ext"
  fi
  [ -x "$TMP/x/$name/bin/node" ] || fail "$name.$ext has no bin/node"
  if ! started=$("$TMP/x/$name/bin/node" -p 'process.version' 2>&1 </dev/null) || [ "$started" != "$ver" ]; then
    hint=
    [ -n "$suffix" ] && hint=" On Alpine: $MUSL_PACKAGES."
    fail "the downloaded Node does not start on this system: $(printf '%s' "$started" | head -n 2 | tr '\n' ' ')$hint"
  fi
  rm -rf "$DIR/node.new" "$DIR/node.old"
  # Moved next to the target first: a temporary folder may be on another file system.
  mv "$TMP/x/$name" "$DIR/node.new" || fail "cannot move Node into $DIR"
  if [ -d "$DIR/node" ]; then mv "$DIR/node" "$DIR/node.old" || fail "cannot replace $DIR/node"; fi
  mv "$DIR/node.new" "$DIR/node" || fail "cannot move Node into $DIR/node"
  rm -rf "$DIR/node.old" "$TMP"
  TMP=
}

npm_install() {
  node_dir=$(dirname "$NODE")
  npm_cli="$node_dir/../lib/node_modules/npm/bin/npm-cli.js"
  spec=${CHEAP_EYES_INSTALL_SPEC:-cheap-eyes@latest}
  say "Installing $spec into $DIR"
  if [ -f "$npm_cli" ]; then
    PATH="$node_dir:$PATH" "$NODE" "$npm_cli" install --prefix "$DIR" --omit=optional --no-audit --no-fund --update-notifier=false --loglevel=error "$spec" </dev/null || fail "npm install failed"
  elif command -v npm >/dev/null 2>&1; then
    PATH="$node_dir:$PATH" npm install --prefix "$DIR" --omit=optional --no-audit --no-fund --update-notifier=false --loglevel=error "$spec" </dev/null || fail "npm install failed"
  else
    fail "no npm next to $NODE and none on PATH"
  fi
}

install_main() {
  detect_platform
  mkdir -p "$DIR" || fail "cannot create $DIR"
  NODE=
  NODE_SOURCE=
  found=$(command -v node 2>/dev/null || true)
  if [ -n "$found" ] && v=$(node_ok "$found"); then
    # A version manager's shim is a script that needs the shell: use the binary it runs.
    if head -c 2 "$found" 2>/dev/null | grep -q '^#!'; then found=$("$found" -p 'process.execPath' </dev/null); fi
    NODE=$found
    NODE_SOURCE=system
    say "Node $v found: $NODE"
    rm -rf "$DIR/node"
  else
    [ -n "$found" ] && say "Node on PATH ($found) is older than $NODE_MIN_MAJOR.$NODE_MIN_MINOR: a separate Node goes into $DIR/node"
    download_node
    NODE="$DIR/node/bin/node"
    NODE_SOURCE=downloaded
  fi
  npm_install
  clients="$DIR/node_modules/cheap-eyes/src/clients.js"
  [ -f "$clients" ] || fail "the installed cheap-eyes has no client registration ($clients); it needs cheap-eyes 0.4.0 or newer"
  "$NODE" "$clients" register --dir "$DIR" --node "$NODE" --node-source "$NODE_SOURCE" </dev/null
  code=$?
  if [ -n "$PROXY" ]; then
    say ""
    say "Proxy for OpenRouter: $DIR/cheap-eyes set https_proxy <the --proxy URL>"
    # In the install folder, so that no cheap-eyes.json of the current folder takes it.
    if ! (cd "$DIR" && "$DIR/cheap-eyes" set https_proxy "$PROXY" </dev/null); then
      say "The proxy was not written (see above). Write it later with: $DIR/cheap-eyes set https_proxy <url>"
      [ "$code" -eq 0 ] && code=1
    fi
  fi
  if [ -n "$ROOTS" ]; then
    say ""
    say "Folders to read: $DIR/cheap-eyes set read_roots --add <the --read-roots folders>"
    # One folder per line in ROOTS (absolute paths, see main); in the install folder, as
    # the proxy.
    old_ifs=$IFS
    IFS='
'
    set -f
    # shellcheck disable=SC2086
    if ! (cd "$DIR" && "$DIR/cheap-eyes" set read_roots --add $ROOTS </dev/null); then
      say "The folders were not added (see above). Add them later with: $DIR/cheap-eyes set read_roots --add <dir>"
      [ "$code" -eq 0 ] && code=1
    fi
    set +f
    IFS=$old_ifs
  fi
  say "Update: run the installer again. Remove: curl -fsSL $SCRIPT_URL | sh -s -- --uninstall (with --purge the state folder and the stored key go too)."
  return $code
}

uninstall_main() {
  if [ ! -d "$DIR" ]; then
    say "cheap-eyes is not installed in $DIR"
    return 0
  fi
  NODE=
  if [ -x "$DIR/node/bin/node" ]; then
    NODE="$DIR/node/bin/node"
  else
    found=$(command -v node 2>/dev/null || true)
    if [ -n "$found" ] && node_ok "$found" >/dev/null; then NODE=$found; fi
  fi
  clients="$DIR/node_modules/cheap-eyes/src/clients.js"
  if [ -z "$NODE" ] || [ ! -f "$clients" ]; then
    fail "cannot remove the client entries (no Node $NODE_MIN_MAJOR.$NODE_MIN_MINOR or newer, or no $clients). Remove the cheap-eyes entries from your clients by hand, then delete $DIR"
  fi
  "$NODE" "$clients" unregister --dir "$DIR" $PURGE </dev/null
  code=$?
  if [ "$code" -ne 0 ]; then
    say "Some client entries were not removed (see above); $DIR is kept so that this can run again."
    return "$code"
  fi
  rm -rf "$DIR" || fail "cannot delete $DIR"
  say "Removed $DIR"
}

USAGE="usage: install.sh [--proxy <url>] [--read-roots <dir>]... | [--uninstall [--purge]]"

# A folder of --read-roots as an absolute path (relative to the current folder), on its
# own line in ROOTS.
add_root() {
  [ -n "$1" ] || fail "--read-roots needs a folder ($USAGE)"
  case "$1" in
    /*) r=$1 ;;
    *) r="$(pwd)/$1" ;;
  esac
  case "$r" in
    *'
'*) fail "--read-roots: a folder name with a line break is not supported" ;;
  esac
  if [ -z "$ROOTS" ]; then ROOTS=$r; else ROOTS="$ROOTS
$r"; fi
}

main() {
  MODE=install
  PURGE=
  PROXY=
  ROOTS=
  while [ $# -gt 0 ]; do
    case "$1" in
      --uninstall | uninstall) MODE=uninstall ;;
      --purge | purge) PURGE=--purge ;;
      --proxy | proxy)
        [ $# -ge 2 ] || fail "--proxy needs a URL ($USAGE)"
        PROXY=$2
        shift
        ;;
      --proxy=*) PROXY=${1#--proxy=} ;;
      --read-roots | read-roots)
        [ $# -ge 2 ] || fail "--read-roots needs a folder ($USAGE)"
        add_root "$2"
        shift
        ;;
      --read-roots=*) add_root "${1#--read-roots=}" ;;
      -h | --help)
        say "$USAGE"
        return 0
        ;;
      *) fail "unknown argument $1 ($USAGE)" ;;
    esac
    shift
  done
  [ -n "${HOME:-}" ] || fail "HOME is not set"
  if [ -n "$PURGE" ] && [ "$MODE" = install ]; then fail "--purge goes with --uninstall"; fi
  # The URL is never printed: it may carry a login.
  if [ -n "$PROXY" ]; then
    case "$PROXY" in
      http://?* | https://?*) ;;
      *) fail "--proxy: an http:// or https:// URL is needed (http://host:port, or http://<USER>:<PASS>@host:port)" ;;
    esac
    [ "$MODE" = install ] || fail "--proxy goes with an install, not with --uninstall"
  fi
  if [ -n "$ROOTS" ] && [ "$MODE" != install ]; then fail "--read-roots goes with an install, not with --uninstall"; fi
  DIR="$HOME/.local/share/cheap-eyes"
  if [ "$MODE" = uninstall ]; then uninstall_main; else install_main; fi
}

main "$@"
