#!/usr/bin/env bash
# run-size-audit.sh — Predeclared Blood React binary/package size auditor.
# Measures exact bytes and decimal MB (1 MB = 1,000,000 bytes) across
# installed, packaged, and compressed download tiers, and runs
# scripts/audit-no-webview.sh on native binaries inside desktop payloads.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
NO_WEBVIEW_AUDIT="$REPO_ROOT/scripts/audit-no-webview.sh"

KIND="desktop"
NAME=""
ARCHIVE_PATH=""
OUT_PATH=""
SKIP_WEBVIEW_AUDIT=0
TARGET_PATH=""

usage() {
    cat <<'EOF'
Usage:
  benchmarks/harness/run-size-audit.sh [options] <file-or-directory>

Options:
  --kind desktop|wasm     Target budget profile (default: desktop)
                          desktop: <= 5,000,000 bytes (5.00 MB)
                          wasm:    <  1,000,000 bytes (1.00 MB)
  --name <label>          Logical artifact name (defaults to basename)
  --archive <path>        Optional pre-built release archive for exact download_bytes
  --out <path>            Write JSON output to file instead of stdout
  --skip-webview-audit    Skip native webview dependency audit (not release-eligible)
  -h, --help              Show this help
EOF
}

json_escape() {
    local s="$1"
    s="${s//\\/\\\\}"
    s="${s//\"/\\\"}"
    s="${s//$'\n'/\\n}"
    s="${s//$'\r'/\\r}"
    s="${s//$'\t'/\\t}"
    printf '%s' "$s"
}

file_size_bytes() {
    local p="$1"
    if stat -c '%s' "$p" >/dev/null 2>&1; then
        stat -c '%s' "$p"
    else
        stat -f '%z' "$p"
    fi
}

bytes_to_decimal_mb() {
    awk -v b="$1" 'BEGIN { printf "%.3f", b / 1000000.0 }'
}

is_native_binary() {
    local p="$1"
    [ -f "$p" ] && [ -s "$p" ] || return 1
    local magic
    magic="$(od -An -tx1 -N4 "$p" 2>/dev/null | tr -d ' \t\r\n' | tr 'A-F' 'a-f')"
    case "$magic" in
        7f454c46|feedface|cefaedfe|feedfacf|cffaedfe|cafebabe|bebafeca|cafebabf|bfbafeca|4d5a*)
            return 0
            ;;
        *)
            return 1
            ;;
    esac
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --kind)
            shift
            [ "$#" -gt 0 ] || { echo "ERROR: --kind requires desktop|wasm" >&2; exit 2; }
            KIND="$1"
            shift
            ;;
        --name)
            shift
            [ "$#" -gt 0 ] || { echo "ERROR: --name requires a label" >&2; exit 2; }
            NAME="$1"
            shift
            ;;
        --archive)
            shift
            [ "$#" -gt 0 ] || { echo "ERROR: --archive requires a path" >&2; exit 2; }
            ARCHIVE_PATH="$1"
            shift
            ;;
        --out)
            shift
            [ "$#" -gt 0 ] || { echo "ERROR: --out requires a path" >&2; exit 2; }
            OUT_PATH="$1"
            shift
            ;;
        --skip-webview-audit)
            SKIP_WEBVIEW_AUDIT=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        --)
            shift
            break
            ;;
        -*)
            echo "ERROR: unknown option: $1" >&2
            usage >&2
            exit 2
            ;;
        *)
            if [ -n "$TARGET_PATH" ]; then
                echo "ERROR: specify a single file or directory to audit" >&2
                exit 2
            fi
            TARGET_PATH="$1"
            shift
            ;;
    esac
done

if [ -z "$TARGET_PATH" ] && [ "$#" -gt 0 ]; then
    TARGET_PATH="$1"
fi

if [ -z "$TARGET_PATH" ] || [ ! -e "$TARGET_PATH" ]; then
    echo "ERROR: target file or directory not found: ${TARGET_PATH:-<none>}" >&2
    usage >&2
    exit 2
fi

case "$KIND" in
    desktop|wasm) ;;
    *)
        echo "ERROR: invalid --kind '$KIND' (expected desktop or wasm)" >&2
        exit 2
        ;;
esac

if [ -z "$NAME" ]; then
    NAME="$(basename "$TARGET_PATH")"
fi

TMPDIR_WORK="$(mktemp -d)"
trap 'rm -rf "$TMPDIR_WORK"' EXIT

FILES=()
if [ -f "$TARGET_PATH" ]; then
    FILES=("$TARGET_PATH")
elif [ -d "$TARGET_PATH" ]; then
    while IFS= read -r -d '' f; do
        FILES+=("$f")
    done < <(find "$TARGET_PATH" -type f -print0 | LC_ALL=C sort -z)
else
    echo "ERROR: target must be a regular file or directory: $TARGET_PATH" >&2
    exit 2
fi

if [ "${#FILES[@]}" -eq 0 ]; then
    echo "ERROR: no files found under $TARGET_PATH" >&2
    exit 2
fi

installed_bytes=0
packaged_bytes=0
native_bins=()
file_entries_json=()

for f in "${FILES[@]}"; do
    sz="$(file_size_bytes "$f")"
    installed_bytes=$((installed_bytes + sz))
    rel_name="$(basename "$f")"
    if [ -d "$TARGET_PATH" ]; then
        rel_name="${f#"$TARGET_PATH"/}"
    fi
    # Exclude separated debug symbol files from packaged runtime payload total,
    # while still keeping them counted in installed_bytes.
    is_debug_sidecar=0
    case "$rel_name" in
        *.pdb|*.dwp|*.debug|*.dSYM/*)
            is_debug_sidecar=1
            ;;
    esac
    if [ "$is_debug_sidecar" -eq 0 ]; then
        packaged_bytes=$((packaged_bytes + sz))
        if [ "$KIND" = "desktop" ] && is_native_binary "$f"; then
            native_bins+=("$f")
        fi
    fi
    file_entries_json+=("{\"path\":\"$(json_escape "$rel_name")\",\"bytes\":${sz},\"mb\":$(bytes_to_decimal_mb "$sz"),\"debug_sidecar\":$([ "$is_debug_sidecar" -eq 1 ] && printf 'true' || printf 'false')}")
done

# Build deterministic tar stream of the target payload to measure compressed
# download tiers (xz -9, zstd -19, gzip -9).
PAYLOAD_STREAM="$TMPDIR_WORK/payload.bin"
if [ -f "$TARGET_PATH" ]; then
    cp "$TARGET_PATH" "$PAYLOAD_STREAM"
else
    tar -cf "$PAYLOAD_STREAM" -C "$TARGET_PATH" .
fi

xz_bytes="null"
xz_mb="null"
if command -v xz >/dev/null 2>&1; then
    xz_bytes="$(xz -9 -c "$PAYLOAD_STREAM" | wc -c | tr -d ' ')"
    xz_mb="$(bytes_to_decimal_mb "$xz_bytes")"
fi

zstd_bytes="null"
zstd_mb="null"
if command -v zstd >/dev/null 2>&1; then
    zstd_bytes="$(zstd -19 -q -c "$PAYLOAD_STREAM" | wc -c | tr -d ' ')"
    zstd_mb="$(bytes_to_decimal_mb "$zstd_bytes")"
fi

gzip_bytes="null"
gzip_mb="null"
if command -v gzip >/dev/null 2>&1; then
    gzip_bytes="$(gzip -9 -c "$PAYLOAD_STREAM" | wc -c | tr -d ' ')"
    gzip_mb="$(bytes_to_decimal_mb "$gzip_bytes")"
fi

provided_archive_bytes="null"
provided_archive_mb="null"
if [ -n "$ARCHIVE_PATH" ]; then
    if [ ! -f "$ARCHIVE_PATH" ]; then
        echo "ERROR: --archive file does not exist: $ARCHIVE_PATH" >&2
        exit 2
    fi
    provided_archive_bytes="$(file_size_bytes "$ARCHIVE_PATH")"
    provided_archive_mb="$(bytes_to_decimal_mb "$provided_archive_bytes")"
fi

# Run no-webview dependency audit for desktop targets.
webview_executed="false"
webview_passed="true"
webview_checked="${#native_bins[@]}"
if [ "$KIND" = "desktop" ] && [ "$SKIP_WEBVIEW_AUDIT" -eq 0 ]; then
    if [ ! -x "$NO_WEBVIEW_AUDIT" ]; then
        echo "ERROR: no-webview audit script missing or not executable: $NO_WEBVIEW_AUDIT" >&2
        exit 2
    fi
    webview_executed="true"
    if [ "${#native_bins[@]}" -gt 0 ]; then
        if ! "$NO_WEBVIEW_AUDIT" --json "${native_bins[@]}" >/dev/null 2>&1; then
            webview_passed="false"
        fi
    fi
fi

# Evaluate predeclared size budget.
if [ "$KIND" = "desktop" ]; then
    limit_bytes=5000000
    limit_mb="5.000"
    budget_metric="packaged_bytes"
    if [ "$packaged_bytes" -le "$limit_bytes" ]; then
        within_budget="true"
    else
        within_budget="false"
    fi
else
    limit_bytes=1000000
    limit_mb="1.000"
    budget_metric="installed_bytes"
    if [ "$installed_bytes" -lt "$limit_bytes" ]; then
        within_budget="true"
    else
        within_budget="false"
    fi
fi

timestamp_utc="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
os_name="$(uname -s)"
arch_name="$(uname -m)"

emit_json() {
    printf '{\n'
    printf '  "schema_version": "blood-react.size-audit.v1",\n'
    printf '  "timestamp_utc": "%s",\n' "$(json_escape "$timestamp_utc")"
    printf '  "name": "%s",\n' "$(json_escape "$NAME")"
    printf '  "target_kind": "%s",\n' "$(json_escape "$KIND")"
    printf '  "unit_system": "decimal_mb (1 MB = 1,000,000 bytes)",\n'
    printf '  "environment": {\n'
    printf '    "os": "%s",\n' "$(json_escape "$os_name")"
    printf '    "arch": "%s"\n' "$(json_escape "$arch_name")"
    printf '  },\n'
    printf '  "totals": {\n'
    printf '    "file_count": %d,\n' "${#FILES[@]}"
    printf '    "installed_bytes": %d,\n' "$installed_bytes"
    printf '    "installed_mb": %s,\n' "$(bytes_to_decimal_mb "$installed_bytes")"
    printf '    "packaged_bytes": %d,\n' "$packaged_bytes"
    printf '    "packaged_mb": %s,\n' "$(bytes_to_decimal_mb "$packaged_bytes")"
    printf '    "download_bytes": {\n'
    printf '      "provided_archive": %s,\n' "$provided_archive_bytes"
    printf '      "xz_9": %s,\n' "$xz_bytes"
    printf '      "zstd_19": %s,\n' "$zstd_bytes"
    printf '      "gzip_9": %s\n' "$gzip_bytes"
    printf '    },\n'
    printf '    "download_mb": {\n'
    printf '      "provided_archive": %s,\n' "$provided_archive_mb"
    printf '      "xz_9": %s,\n' "$xz_mb"
    printf '      "zstd_19": %s,\n' "$zstd_mb"
    printf '      "gzip_9": %s\n' "$gzip_mb"
    printf '    }\n'
    printf '  },\n'
    printf '  "budget": {\n'
    printf '    "metric": "%s",\n' "$budget_metric"
    printf '    "limit_bytes": %d,\n' "$limit_bytes"
    printf '    "limit_mb": %s,\n' "$limit_mb"
    printf '    "within_budget": %s\n' "$within_budget"
    printf '  },\n'
    printf '  "no_webview_audit": {\n'
    printf '    "executed": %s,\n' "$webview_executed"
    printf '    "passed": %s,\n' "$webview_passed"
    printf '    "checked_binaries": %d\n' "$webview_checked"
    printf '  },\n'
    printf '  "files": [\n'
    local i=0
    local n="${#file_entries_json[@]}"
    for entry in "${file_entries_json[@]}"; do
        i=$((i + 1))
        if [ "$i" -lt "$n" ]; then
            printf '    %s,\n' "$entry"
        else
            printf '    %s\n' "$entry"
        fi
    done
    printf '  ]\n'
    printf '}\n'
}

if [ -n "$OUT_PATH" ]; then
    emit_json > "$OUT_PATH"
else
    emit_json
fi

if [ "$webview_executed" = "true" ] && [ "$webview_passed" = "false" ]; then
    echo "ERROR: no-webview dependency audit FAILED for $NAME" >&2
    exit 1
fi
