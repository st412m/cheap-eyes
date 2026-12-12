#!/bin/sh
# Double-click launcher for macOS: runs install.sh from the same folder (or, when this
# file was downloaded alone, the published one), then waits so the window stays open.
# Arguments go to install.sh: --proxy <url>, --read-roots <dir> | --uninstall [--purge].
here=$(cd "$(dirname "$0")" && pwd)
if [ -f "$here/install.sh" ]; then
  sh "$here/install.sh" "$@"
else
  curl -fsSL https://raw.githubusercontent.com/st412m/cheap-eyes/main/install/install.sh | sh -s -- "$@"
fi
code=$?
printf '\nPress Return to close this window. '
read -r _ || true
exit $code
