#!/bin/sh
# Installs Croche Code for the current user. Run the same line again to update. No sudo.
# croche/install/pack.py fills in the version and the three checksums.
set -eu

version=@VERSION@
sum_darwin_arm64=@SHA256_DARWIN_ARM64@
sum_linux_arm64=@SHA256_LINUX_ARM64@
sum_linux_x64=@SHA256_LINUX_X64@
releases=https://github.com/H1R-AI/croche-code/releases/download/v$version

fail() {
  echo "$1" >&2
  exit 1
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d ' ' -f 1
}

# Everything is in main, called on the last line, so a cut-off download of this script runs nothing.
main() {
  [ -n "${HOME:-}" ] || fail "HOME is not set, so there is no folder to install Croche Code in."

  case "$(uname -s)/$(uname -m)" in
    Darwin/arm64) platform=darwin-arm64 sum=$sum_darwin_arm64 ;;
    Darwin/*)
      # A terminal under Rosetta reports x86_64 on Apple silicon.
      [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ] ||
        fail "Croche Code needs a Mac with Apple silicon. It does not run on Intel Macs."
      platform=darwin-arm64 sum=$sum_darwin_arm64
      ;;
    Linux/aarch64 | Linux/arm64) platform=linux-arm64 sum=$sum_linux_arm64 ;;
    Linux/x86_64) platform=linux-x64 sum=$sum_linux_x64 ;;
    *) fail "Croche Code runs on Macs with Apple silicon and on 64-bit Linux (x64 or arm64). This system is not supported." ;;
  esac

  for tool in curl tar gzip; do
    command -v "$tool" >/dev/null 2>&1 || fail "The install needs $tool. Install $tool, then run the same line again."
  done
  command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1 ||
    fail "The install needs sha256sum or shasum to check the download. Install one, then run the same line again."

  bin=$HOME/.local/bin
  docs=$HOME/.local/share/croche-code
  [ ! -d "$bin/croche-code" ] ||
    fail "$bin/croche-code is a folder. Move it away, then run the same line again. Nothing was changed."
  mkdir -p "$bin" "$docs" || fail "Could not create $bin and $docs."
  # Next to the target, so the last step is one rename and a failed update leaves the old version in place.
  new=$(mktemp -d "$bin/.croche-code.XXXXXX") || fail "Could not write to $bin."
  trap 'rm -rf "$new"' EXIT
  trap 'exit 1' HUP INT TERM

  name=croche-code-$version-$platform.tar.gz
  echo "Downloading Croche Code $version for $platform"
  if [ -t 2 ]; then bar=--progress-bar; else bar=-sS; fi
  curl -fL "$bar" --proto '=https' --tlsv1.2 --retry 3 -o "$new/$name" "$releases/$name" ||
    fail "The download did not finish. Nothing was changed. Run the same line again."
  [ "$(sha256 "$new/$name")" = "$sum" ] ||
    fail "The download does not match its SHA-256 checksum. Nothing was changed. Run the same line again."
  tar -xzof "$new/$name" -C "$new" croche-code LICENSE THIRD-PARTY-NOTICES.txt ||
    fail "Could not unpack the download. Nothing was changed. Check the free disk space."
  chmod 755 "$new/croche-code"

  # Start it once, without a sign-in and with an empty home, before it replaces a version that works.
  mkdir "$new/home" "$new/work"
  if ! said=$(cd "$new/work" && HOME="$new/home" "$new/croche-code" --version 2>&1 </dev/null); then
    case "$platform $said" in
      *libatomic.so*)
        fail "Croche Code needs the system package libatomic. Install it, then run the same line again.
  Debian, Ubuntu:        sudo apt install libatomic1
  Fedora, Amazon Linux:  sudo dnf install libatomic" ;;
      linux*) fail "Croche Code does not start on this Linux. It needs glibc 2.28 or later. Alpine Linux is not supported. Nothing was changed.
  The system said: $said" ;;
      *) fail "Croche Code does not start on this Mac. It needs macOS 13.5 or later. Nothing was changed.
  The system said: $said" ;;
    esac
  fi

  # The licences are kept by version. If the last step fails, the old program still has its own.
  # Nothing in this folder is ever deleted: it can hold files of the user.
  mkdir -p "$docs/$version"
  mv -f "$new/LICENSE" "$new/THIRD-PARTY-NOTICES.txt" "$docs/$version/"
  mv -f "$new/croche-code" "$bin/croche-code" || fail "Could not write $bin/croche-code. The program there was not changed."

  echo "Croche Code $version beta is installed in $bin."
  found=$(command -v croche-code || true)
  if [ "$found" != "$bin/croche-code" ]; then
    # The dollar and tilde signs are for the user's own shell.
    # shellcheck disable=SC2016,SC2088
    case "$(basename "${SHELL:-sh}")" in
      zsh) echo "To start it by name, run this line once and open a new terminal:"
        echo '  echo '\''export PATH="$HOME/.local/bin:$PATH"'\'' >> ~/.zshrc' ;;
      bash) echo "To start it by name, run this line once and open a new terminal:"
        if [ "$platform" = darwin-arm64 ]; then rc='~/.bash_profile'; else rc='~/.bashrc'; fi
        echo '  echo '\''export PATH="$HOME/.local/bin:$PATH"'\'' >> '"$rc" ;;
      fish) echo "To start it by name, run this line once:"
        echo '  fish_add_path ~/.local/bin' ;;
      *) echo "To start it by name, add $bin to your PATH." ;;
    esac
  fi
  echo "Then go to a project folder and run: croche-code"
}

main "$@"
