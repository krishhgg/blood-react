#!/usr/bin/env bash
# Repository hygiene checks for Blood React.
set -euo pipefail

EXPECTED_BLOOD_VERSION="0.0.23"

repo_root=$(git rev-parse --show-toplevel)
cd "$repo_root"

tmp_dir=$(mktemp -d)
cleanup() {
  rm -rf "$tmp_dir"
}
trap cleanup EXIT

failed=0

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  failed=1
}

# 1. Check shell script syntax for all tracked *.sh scripts.
script_list="${tmp_dir}/tracked-scripts.bin"
git ls-files -z -- '*.sh' > "$script_list"
script_count=0
while IFS= read -r -d '' script; do
  [ -n "$script" ] || continue
  [ -e "$script" ] || continue
  script_count=$((script_count + 1))
  if ! bash -n "$script" >/dev/null 2>&1; then
    fail "bash syntax check failed for $script"
  fi
  IFS= read -r shebang < "$script" || shebang=""
  case "$shebang" in
    "#!/bin/sh"|"#!/bin/sh "*|"#!/usr/bin/env sh"|"#!/usr/bin/env sh "*)
      if ! sh -n "$script" >/dev/null 2>&1; then
        fail "POSIX sh syntax check failed for $script"
      fi
      ;;
  esac
done < "$script_list"
if [ "$script_count" -eq 0 ]; then
  fail "no tracked shell scripts found (*.sh)"
else
  printf 'ok: validated syntax for %s tracked shell script(s)\n' "$script_count"
fi

# 2. Confirm workspace.blood and CI workflow pin the expected Blood toolchain version.
if [ ! -f workspace.blood ]; then
  fail "workspace.blood is missing"
else
  escaped_version=$(printf '%s' "$EXPECTED_BLOOD_VERSION" | sed 's/\./\\./g')
  if ! grep -Eq "^[[:space:]]*toolchain:[[:space:]]*\"${escaped_version}\"[[:space:]]*$" workspace.blood; then
    fail "workspace.blood must pin toolchain: \"${EXPECTED_BLOOD_VERSION}\""
  else
    printf 'ok: workspace.blood pins Blood %s\n' "$EXPECTED_BLOOD_VERSION"
  fi

  if [ -f .github/workflows/ci.yml ]; then
    if ! grep -Eq "^[[:space:]]*BLOOD_VERSION:[[:space:]]*\"${escaped_version}\"[[:space:]]*$" .github/workflows/ci.yml; then
      fail ".github/workflows/ci.yml must pin BLOOD_VERSION: \"${EXPECTED_BLOOD_VERSION}\""
    else
      printf 'ok: .github/workflows/ci.yml pins Blood %s\n' "$EXPECTED_BLOOD_VERSION"
    fi
  fi
fi

# 3. Verify no tracked .env* or private key files (NUL-safe for non-ASCII, quoted, or space paths).
tracked_list="${tmp_dir}/tracked-files.bin"
git ls-files -z > "$tracked_list"

forbidden_files=()
while IFS= read -r -d '' file; do
  [ -n "$file" ] || continue
  base=${file##*/}
  case "$base" in
    .env.example|.env.sample|.env.template)
      ;;
    .env|.env.*)
      forbidden_files+=("$file")
      ;;
    *.pem|*.key|*.p12|*.pfx|*.jks|*.keystore|*.ppk|id_rsa|id_ed25519|id_ecdsa|id_dsa)
      forbidden_files+=("$file")
      ;;
  esac
done < "$tracked_list"

if [ "${#forbidden_files[@]}" -gt 0 ]; then
  fail "tracked .env* or private key files found:"
  for file in "${forbidden_files[@]}"; do
    printf '  %q\n' "$file" >&2
  done
else
  printf 'ok: no tracked .env* or private key files\n'
fi

# 4. Verify no embedded private keys or local home-path leaks in tracked files.
# Prints filenames only (-l -z) so sensitive content is never echoed into CI logs.
scan_tracked_files() {
  local label=$1
  local pattern=$2
  local match_list="${tmp_dir}/grep-matches.bin"
  local rc=0

  set +e
  git grep -lI -z -E -e "$pattern" -- . > "$match_list"
  rc=$?
  set -e

  if [ "$rc" -eq 0 ]; then
    fail "${label} found in tracked files (filenames only; matching content redacted):"
    while IFS= read -r -d '' matched_file; do
      [ -n "$matched_file" ] || continue
      printf '  %q\n' "$matched_file" >&2
    done < "$match_list"
  elif [ "$rc" -gt 1 ]; then
    fail "git grep failed while scanning for ${label} (exit ${rc})"
  else
    printf 'ok: no %s in tracked files\n' "$label"
  fi
}

# Split literals so this script does not match its own regex definitions.
private_key_pattern='-----BEGIN'' ([A-Z0-9 ]+ )?PRIVATE KEY-----'
scan_tracked_files "private key headers" "$private_key_pattern"

# Anchor before /Users/ or /home/ to avoid flagging ordinary URLs such as
# https://example.com/Users/foo/, while still catching file:/// home URIs and
# Windows paths whose usernames contain spaces.
unix_home_pattern='(^|file://|[^A-Za-z0-9._:/-])(/(Us''ers|ho''me)/[A-Za-z0-9._-]+/)'
win_home_pattern='(^|[^A-Za-z0-9_])[A-Za-z]:(\\{1,2}|/)Us''ers(\\{1,2}|/)[A-Za-z0-9._-]+( [A-Za-z0-9._-]+)*(\\{1,2}|/)'
home_path_pattern="${unix_home_pattern}|${win_home_pattern}"
scan_tracked_files "local home-path leaks" "$home_path_pattern"

if [ "$failed" -ne 0 ]; then
  exit 1
fi

printf 'ok: all repository hygiene checks passed\n'
