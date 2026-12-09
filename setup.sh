#!/usr/bin/env sh
# Studio setup for macOS, Linux and Windows Subsystem for Linux (WSL).
#   ./setup.sh            check prerequisites, install npm packages, create the data folder
#   ./setup.sh --check    only check prerequisites
# Windows (native): run setup.cmd instead.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Studio needs Node.js 22.12 or newer, and 'node' was not found on your PATH."
  case "$(uname -s)" in
    Darwin) echo "  Install it with:  brew install node   (or download from https://nodejs.org)" ;;
    *)      echo "  Install it from https://nodejs.org or with your package manager / nvm." ;;
  esac
  echo "Then open a new terminal and run ./setup.sh again."
  exit 1
fi
exec node scripts/setup.mjs "$@"
