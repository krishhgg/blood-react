#!/usr/bin/env sh
# Repository hygiene checks for Blood React.
set -eu

EXPECTED_BLOOD_VERSION="0.0.23"

repo_root=$(git rev-parse --show-toplevel)
cd "$repo_root"

failed=0

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  failed=1
}

# 1. Check shell script syntax for scripts/*.sh.
if ! command -v bash >/dev/null 2>&1; then
  fail "bash is required to validate scripts/*.sh syntax"
else
  script_count=0
  for script in scripts/*.sh; do
    [ -e "$script" ] || continue
    script_count=$((script_count + 1))
    if ! bash -n "$script"; then
      fail "bash syntax check failed for $script"
    fi
    IFS= read -r shebang < "$script" || shebang=""
    case "$shebang" in
      "#!/bin/sh"|"#!/bin/sh "*|"#!/usr/bin/env sh"|"#!/usr/bin/env sh "*)
        if ! sh -n "$script"; then
          fail "POSIX sh syntax check failed for $script"
        fi
        ;;
    esac
  done
  if [ "$script_count" -eq 0 ]; then
    fail "no shell scripts found under scripts/*.sh"
  else
    printf 'ok: validated syntax for %s script(s) under scripts/*.sh\n' "$script_count"
  fi
fi

# 2. Confirm workspace.blood pins the expected Blood toolchain version.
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

find_forbidden_files() {
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    base=${file##*/}
    case "$base" in
      .env.example|.env.sample|.env.template)
        ;;
      .env|.env.*)
        printf '%s\n' "$file"
        ;;
      *.pem|*.key|*.p12|*.pfx|*.jks|*.keystore|*.ppk|id_rsa|id_ed25519|id_ecdsa|id_dsa)
        printf '%s\n' "$file"
        ;;
    esac
  done
}

# 3. Verify no tracked .env* or private key files.
tracked_files=$(git ls-files)
forbidden_files=$(printf '%s\n' "$tracked_files" | find_forbidden_files)
if [ -n "$forbidden_files" ]; then
  fail "tracked .env* or private key files found:"
  printf '%s\n' "$forbidden_files" >&2
else
  printf 'ok: no tracked .env* or private key files\n'
fi

# 4. Verify no embedded private keys or local home-path leaks in tracked files.
# Split literals so this script does not match its own regex definitions.
private_key_pattern='-----BEGIN'' ([A-Z0-9 ]+ )?PRIVATE KEY-----'
set +e
key_matches=$(git grep -nI -E -e "$private_key_pattern" -- .)
key_rc=$?
set -e
if [ "$key_rc" -eq 0 ]; then
  fail "private key material found in tracked files:"
  printf '%s\n' "$key_matches" >&2
elif [ "$key_rc" -gt 1 ]; then
  fail "git grep failed while scanning for private key material (exit $key_rc)"
else
  printf 'ok: no private key headers in tracked files\n'
fi

home_path_pattern='(/Us''ers/[A-Za-z0-9._-]+/|/ho''me/[A-Za-z0-9._-]+/|C:\\{1,2}Us''ers\\{1,2}[A-Za-z0-9._-]+\\{1,2})'
set +e
path_matches=$(git grep -nI -E -e "$home_path_pattern" -- .)
path_rc=$?
set -e
if [ "$path_rc" -eq 0 ]; then
  fail "forbidden local home-path leaks found in tracked files:"
  printf '%s\n' "$path_matches" >&2
elif [ "$path_rc" -gt 1 ]; then
  fail "git grep failed while scanning for local home-path leaks (exit $path_rc)"
else
  printf 'ok: no local home-path leaks in tracked files\n'
fi

if [ "$failed" -ne 0 ]; then
  exit 1
fi

printf 'ok: all repository hygiene checks passed\n'
