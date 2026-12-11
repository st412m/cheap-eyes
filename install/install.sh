#!/bin/sh
# cheap-eyes installer for macOS and Linux. Node: the one on PATH when it is 22.21 or
# newer, else the current LTS from nodejs.org, checked against the release's
# SHASUMS256.txt, in the install folder. Then cheap-eyes from npm into the same folder,
# and the server registered in the MCP clients found (src/clients.js of the package).
# No root, no PATH change, nothing outside the install folder but the client entries.
#
#   curl -fsSL https://raw.githubusercontent.com/st412m/cheap-eyes/main/install/install.sh | sh
#   sh install.sh                     install, or update when run again
#   sh install.sh --uninstall         remove the client entries and the install folder
#   sh install.sh --uninstall --purge also delete the state folder (results, stored key)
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

is_musl() {
  for f in /lib/ld-musl-*.so.1; do
    [ -e "$f" ] && return 0
  done
  ldd --version 2>&1 | grep -qi musl
}

# Puts the current Node LTS into $DIR/node unless it is there already.
download_node() {
  if [ "$OS" = linux ] && is_musl; then
    fail "this Linux uses musl libc (Alpine). This installer downloads only the glibc builds of Node. Install Node $NODE_MIN_MAJOR.$NODE_MIN_MINOR or newer from your system packages and run it again, or use the Docker image (ghcr.io/st412m/cheap-eyes)."
  fi
  if [ "$OS" = darwin ]; then
    key="osx-$ARCH-tar"
    ext=tar.gz
  else
    key="linux-$ARCH"
    if command -v xz >/dev/null 2>&1; then ext=tar.xz; else ext=tar.gz; fi
  fi
  TMP=$(mktemp -d 2>/dev/null || mktemp -d -t cheap-eyes) || fail "cannot create a temporary folder"
  fetch "$DIST/index.json" "$TMP/index.json" || fail "cannot download $DIST/index.json"
  ver=$(grep '"lts":"' "$TMP/index.json" | grep "\"$key\"" | head -n 1 | sed 's/^.*"version":"\(v[0-9.]*\)".*$/\1/')
  case "$ver" in v[0-9]*) ;; *) fail "no LTS release of Node for $key in $DIST/index.json" ;; esac
  name="node-$ver-$OS-$ARCH"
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

main() {
  MODE=install
  PURGE=
  for a in "$@"; do
    case "$a" in
      --uninstall | uninstall) MODE=uninstall ;;
      --purge | purge) PURGE=--purge ;;
      -h | --help)
        say "usage: install.sh [--uninstall [--purge]]"
        return 0
        ;;
      *) fail "unknown argument $a (usage: install.sh [--uninstall [--purge]])" ;;
    esac
  done
  [ -n "${HOME:-}" ] || fail "HOME is not set"
  if [ -n "$PURGE" ] && [ "$MODE" = install ]; then fail "--purge goes with --uninstall"; fi
  DIR="$HOME/.local/share/cheap-eyes"
  if [ "$MODE" = uninstall ]; then uninstall_main; else install_main; fi
}

main "$@"
