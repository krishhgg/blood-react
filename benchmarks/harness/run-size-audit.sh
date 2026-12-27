#!/usr/bin/env bash
# run-size-audit.sh — Predeclared Blood React binary/package size auditor.
# Measures exact dereferenced bytes and decimal MB (1 MB = 1,000,000 bytes)
# across installed, packaged, and compressed download tiers (feeding the exact
# same non-debug packaged file manifest to both packaged accounting and
# compression), and fails closed via scripts/audit-no-webview.sh when a desktop
# payload links forbidden webview runtimes or contains zero inspectable binaries.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
NO_WEBVIEW_AUDIT="$REPO_ROOT/scripts/audit-no-webview.sh"

KIND="desktop"
NAME=""
ARCHIVE_PATH=""
OUT_PATH=""
SKIP_WEBVIEW_AUDIT=0
SELF_TEST=0
TARGET_PATH=""

usage() {
    cat <<'EOF'
Usage:
  benchmarks/harness/run-size-audit.sh [options] <file-or-directory>
  benchmarks/harness/run-size-audit.sh --self-test

Options:
  --kind desktop|wasm     Target budget profile (default: desktop)
                          desktop: <= 5,000,000 bytes (5.00 MB)
                          wasm:    <  1,000,000 bytes (1.00 MB)
  --name <label>          Logical artifact name (defaults to basename)
  --archive <path>        Optional pre-built release archive for exact download_bytes
  --out <path>            Write JSON output to file instead of stdout
  --skip-webview-audit    Skip native webview dependency audit (marks release_eligible: false)
  --self-test             Run built-in regression checks (symlinks, zero-binary fail-closed, debug sidecars)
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

# Always dereference symlinks (-L) so symlinked payloads measure true target bytes.
file_size_bytes() {
    local p="$1"
    if stat -L -c '%s' "$p" >/dev/null 2>&1; then
        stat -L -c '%s' "$p"
    else
        stat -L -f '%z' "$p"
    fi
}

bytes_to_decimal_mb() {
    awk -v b="$1" 'BEGIN { printf "%.3f", b / 1000000.0 }'
}

# Returns:
#   0 = verified native binary (ELF, Mach-O, or PE magic bytes)
#   1 = verified non-native file (empty or readable regular file with non-binary magic)
#   2 = inspection error (unreadable file, missing od/tr, or od/tr non-zero exit)
is_native_binary() {
    local p="$1"
    if [ ! -f "$p" ] || [ ! -r "$p" ]; then
        echo "ERROR: cannot read file for native binary check: $(basename "$p")" >&2
        return 2
    fi
    if [ ! -s "$p" ]; then
        return 1
    fi
    if ! command -v od >/dev/null 2>&1 || ! command -v tr >/dev/null 2>&1; then
        echo "ERROR: required tools 'od' or 'tr' missing for magic-byte inspection" >&2
        return 2
    fi
    local raw_magic=""
    raw_magic="$(od -An -tx1 -N4 "$p")" || return 2
    local magic=""
    magic="$(printf '%s' "$raw_magic" | tr -d ' \t\r\n' | tr 'A-F' 'a-f')" || return 2
    if [ -z "$magic" ]; then
        echo "ERROR: od returned empty magic bytes for non-empty file: $(basename "$p")" >&2
        return 2
    fi
    case "$magic" in
        7f454c46|feedface|cefaedfe|feedfacf|cffaedfe|cafebabe|bebafeca|cafebabf|bfbafeca|4d5a*)
            return 0
            ;;
        *)
            return 1
            ;;
    esac
}

is_debug_sidecar_path() {
    local rel="$1"
    case "$rel" in
        *.pdb|*.dwp|*.debug|*.dSYM/*|*/.dSYM/*)
            return 0
            ;;
        *)
            return 1
            ;;
    esac
}

SELF_TEST_TMP=""
cleanup_self_test() {
    if [ -n "${SELF_TEST_TMP:-}" ] && [ -d "$SELF_TEST_TMP" ]; then
        chmod -R u+rwx "$SELF_TEST_TMP" 2>/dev/null || true
        rm -rf "$SELF_TEST_TMP"
    fi
}

run_self_test() {
    echo "Running run-size-audit.sh self-test..."
    SELF_TEST_TMP="$(mktemp -d)"
    local tmp="$SELF_TEST_TMP"
    trap cleanup_self_test EXIT

    # 1. Regression test: symlink to a 1,000,000-byte Wasm file must measure 1,000,000 bytes (not 8) and fail < 1 MB budget.
    head -c 1000000 /dev/zero > "$tmp/big.wasm"
    ln -s "big.wasm" "$tmp/link.wasm"
    local sym_json
    sym_json="$("$0" --kind wasm --name symlink-wasm "$tmp/link.wasm")"
    printf '%s\n' "$sym_json" | node -e '
        const d = JSON.parse(require("fs").readFileSync(0, "utf8"));
        if (d.totals.installed_bytes !== 1000000) {
            console.error("Expected 1000000 bytes for symlink target, got", d.totals.installed_bytes);
            process.exit(1);
        }
        if (d.budget.within_budget !== false) {
            console.error("Expected 1,000,000-byte wasm to fail strict < 1 MB budget");
            process.exit(1);
        }
    '
    echo "  [ok] Symlink dereference check: 1,000,000-byte symlink measured accurately and failed < 1 MB wasm budget"

    # 2. Regression test: dangling symlink must fail closed.
    ln -s "nonexistent.bin" "$tmp/dangling.wasm"
    if "$0" --kind wasm "$tmp/dangling.wasm" >/dev/null 2>&1; then
        echo "SELF-TEST FAILED: dangling symlink was not rejected" >&2
        return 1
    fi
    echo "  [ok] Dangling symlink failed closed"

    # 3. Regression test: plain-text-only desktop target MUST fail closed (no_webview_audit.passed === false, non-zero exit).
    printf 'plain text payload\n' > "$tmp/readme.txt"
    local text_rc=0
    local text_json=""
    text_json="$("$0" --kind desktop --name text-only "$tmp/readme.txt" 2>/dev/null)" || text_rc=$?
    if [ "$text_rc" -eq 0 ]; then
        echo "SELF-TEST FAILED: plain-text desktop target passed with zero inspectable binaries" >&2
        return 1
    fi
    printf '%s\n' "$text_json" | node -e '
        const d = JSON.parse(require("fs").readFileSync(0, "utf8"));
        if (d.no_webview_audit.passed !== false || d.no_webview_audit.checked_binaries !== 0) {
            console.error("Expected no_webview_audit.passed=false and checked_binaries=0, got", d.no_webview_audit);
            process.exit(1);
        }
    '
    echo "  [ok] Plain-text desktop target failed closed with no_webview_audit.passed=false"

    # 4. Regression test: compression must exclude debug sidecars (.pdb) just like packaged_bytes.
    local clean_bin=""
    for cand in /bin/true /usr/bin/true /usr/bin/env; do
        if [ -f "$cand" ] && [ -r "$cand" ]; then
            clean_bin="$cand"
            break
        fi
    done
    mkdir -p "$tmp/pkg-clean" "$tmp/pkg-with-pdb"
    cp "$clean_bin" "$tmp/pkg-clean/demo"
    cp "$clean_bin" "$tmp/pkg-with-pdb/demo"
    # Add 150,000 bytes of incompressible random data in demo.pdb
    head -c 150000 /dev/urandom > "$tmp/pkg-with-pdb/demo.pdb"

    local j_clean j_pdb
    j_clean="$("$0" --kind desktop --name clean-dir "$tmp/pkg-clean")"
    j_pdb="$("$0" --kind desktop --name pdb-dir "$tmp/pkg-with-pdb")"
    node -e '
        const a = JSON.parse(process.argv[1]);
        const b = JSON.parse(process.argv[2]);
        if (a.totals.packaged_bytes !== b.totals.packaged_bytes) {
            console.error("packaged_bytes mismatch:", a.totals.packaged_bytes, b.totals.packaged_bytes);
            process.exit(1);
        }
        if (b.totals.installed_bytes !== a.totals.installed_bytes + 150000) {
            console.error("installed_bytes should include .pdb:", a.totals.installed_bytes, b.totals.installed_bytes);
            process.exit(1);
        }
        if (b.totals.download_bytes.gzip_9 > a.totals.download_bytes.gzip_9 + 1024) {
            console.error("gzip_9 leaked excluded .pdb sidecar:", a.totals.download_bytes.gzip_9, "vs", b.totals.download_bytes.gzip_9);
            process.exit(1);
        }
    ' "$j_clean" "$j_pdb"
    echo "  [ok] Debug sidecar exclusion check: 150 KB random .pdb excluded from both packaged_bytes and compressed download sizes"

    # 5. Regression test: unreadable subdirectory (chmod 000) MUST fail closed with exit 2 and zero JSON.
    mkdir -p "$tmp/locked/vendor"
    cp "$clean_bin" "$tmp/locked/demo"
    head -c 6000000 /dev/zero > "$tmp/locked/vendor/hidden.bin"
    chmod 000 "$tmp/locked/vendor"
    local locked_rc=0
    local locked_out=""
    locked_out="$("$0" --kind desktop --name locked-dir "$tmp/locked" 2>/dev/null)" || locked_rc=$?
    chmod 700 "$tmp/locked/vendor"
    if [ "$locked_rc" -ne 2 ] || [ -n "$locked_out" ]; then
        echo "SELF-TEST FAILED: unreadable subdirectory (chmod 000) did not fail closed (rc=$locked_rc, stdout_bytes=${#locked_out})" >&2
        return 1
    fi
    echo "  [ok] Unreadable subdirectory (chmod 000) failed closed (exit 2, zero JSON)"

    # 6. Regression test: dangling symlink inside a symlinked directory MUST fail closed with exit 2 and zero JSON.
    mkdir -p "$tmp/ext-dir" "$tmp/with-symdir"
    cp "$clean_bin" "$tmp/with-symdir/demo"
    ln -s "does-not-exist.so" "$tmp/ext-dir/broken.so"
    ln -s "$tmp/ext-dir" "$tmp/with-symdir/linked-vendor"
    local broken_rc=0
    local broken_out=""
    broken_out="$("$0" --kind desktop --name broken-symdir "$tmp/with-symdir" 2>/dev/null)" || broken_rc=$?
    if [ "$broken_rc" -ne 2 ] || [ -n "$broken_out" ]; then
        echo "SELF-TEST FAILED: dangling symlink inside symlinked subdirectory did not fail closed (rc=$broken_rc, stdout_bytes=${#broken_out})" >&2
        return 1
    fi
    echo "  [ok] Dangling symlink inside symlinked subdirectory failed closed (exit 2, zero JSON)"

    # 7a. Regression test: ancestor symlink cycle inside target directory with a real native binary
    #     MUST fail closed with exit 2 and emit zero JSON on stdout.
    mkdir -p "$tmp/cycle-dir/sub"
    cp "$clean_bin" "$tmp/cycle-dir/demo"
    ln -s "$tmp/cycle-dir" "$tmp/cycle-dir/sub/loop"
    local cycle_rc=0
    local cycle_out=""
    cycle_out="$("$0" --kind desktop --name cycle-dir "$tmp/cycle-dir" 2>/dev/null)" || cycle_rc=$?
    if [ "$cycle_rc" -ne 2 ] || [ -n "$cycle_out" ]; then
        echo "SELF-TEST FAILED: ancestor symlink cycle inside target directory did not fail closed (rc=$cycle_rc, stdout_bytes=${#cycle_out})" >&2
        return 1
    fi
    echo "  [ok] Ancestor symlink cycle with real native binary failed closed (exit 2, zero JSON)"

    # 7b. Regression test: symlink pointing to parent ancestor above target directory MUST fail closed.
    mkdir -p "$tmp/parent-cycle/target"
    cp "$clean_bin" "$tmp/parent-cycle/target/demo"
    ln -s "$tmp/parent-cycle" "$tmp/parent-cycle/target/up"
    local parent_rc=0
    local parent_out=""
    parent_out="$("$0" --kind desktop --name parent-cycle "$tmp/parent-cycle/target" 2>/dev/null)" || parent_rc=$?
    if [ "$parent_rc" -ne 2 ] || [ -n "$parent_out" ]; then
        echo "SELF-TEST FAILED: parent-ancestor symlink cycle did not fail closed (rc=$parent_rc, stdout_bytes=${#parent_out})" >&2
        return 1
    fi
    echo "  [ok] Parent-ancestor symlink cycle failed closed (exit 2, zero JSON)"

    # 7c. Regression test: nested symlink cycle inside an external symlinked directory MUST fail closed.
    mkdir -p "$tmp/ext-cycle/inner" "$tmp/nested-cycle"
    cp "$clean_bin" "$tmp/nested-cycle/demo"
    ln -s "$tmp/ext-cycle" "$tmp/ext-cycle/inner/back"
    ln -s "$tmp/ext-cycle" "$tmp/nested-cycle/vendor"
    local nested_rc=0
    local nested_out=""
    nested_out="$("$0" --kind desktop --name nested-cycle "$tmp/nested-cycle" 2>/dev/null)" || nested_rc=$?
    if [ "$nested_rc" -ne 2 ] || [ -n "$nested_out" ]; then
        echo "SELF-TEST FAILED: nested symlink cycle did not fail closed (rc=$nested_rc, stdout_bytes=${#nested_out})" >&2
        return 1
    fi
    echo "  [ok] Nested symlink cycle inside external symlinked directory failed closed (exit 2, zero JSON)"

    # 7d. Regression test: non-cyclic diamond symlink DAG MUST succeed (active ancestor stack, not global visited set).
    mkdir -p "$tmp/shared-dag" "$tmp/diamond-dir"
    cp "$clean_bin" "$tmp/shared-dag/demo"
    ln -s "$tmp/shared-dag" "$tmp/diamond-dir/a"
    ln -s "$tmp/shared-dag" "$tmp/diamond-dir/b"
    local dag_json=""
    dag_json="$("$0" --kind desktop --name diamond-dir "$tmp/diamond-dir")"
    printf '%s\n' "$dag_json" | node -e '
        const d = JSON.parse(require("fs").readFileSync(0, "utf8"));
        if (d.totals.file_count !== 2 || d.release_eligible !== true) {
            console.error("Expected 2 dereferenced files and release_eligible=true for diamond DAG, got", d);
            process.exit(1);
        }
    '
    echo "  [ok] Non-cyclic diamond symlink DAG succeeded with exact dereferenced file count"

    # 7e. Regression test: acyclic symlink-plus-`..` target path MUST NOT trigger a false cycle
    #     from lexical abspath() parent seeding; auditing via `virtual/link/../payload` must match
    #     auditing `physical/payload` directly (exit 0, identical binary counts and sizes).
    mkdir -p "$tmp/lex-dag/virtual" "$tmp/lex-dag/physical/child" "$tmp/lex-dag/physical/payload"
    cp "$clean_bin" "$tmp/lex-dag/physical/child/copy"
    cp "$clean_bin" "$tmp/lex-dag/physical/payload/elf"
    ln -s "../physical/child" "$tmp/lex-dag/virtual/link"
    ln -s "../../virtual" "$tmp/lex-dag/physical/payload/also"
    local j_phys="" j_virt=""
    j_phys="$("$0" --kind desktop --name lex-dag-physical "$tmp/lex-dag/physical/payload")"
    j_virt="$("$0" --kind desktop --name lex-dag-virtual "$tmp/lex-dag/virtual/link/../payload")"
    node -e '
        const a = JSON.parse(process.argv[1]);
        const b = JSON.parse(process.argv[2]);
        for (const [label, d] of [["physical", a], ["virtual/link/../payload", b]]) {
            if (d.release_eligible !== true || d.totals.file_count !== 2 || d.no_webview_audit.checked_binaries !== 2) {
                console.error(`Expected 2 checked binaries and release_eligible=true for ${label}, got`, d);
                process.exit(1);
            }
        }
        if (
            a.totals.file_count !== b.totals.file_count ||
            a.totals.installed_bytes !== b.totals.installed_bytes ||
            a.totals.packaged_bytes !== b.totals.packaged_bytes ||
            a.no_webview_audit.checked_binaries !== b.no_webview_audit.checked_binaries
        ) {
            console.error("Mismatch between physical/payload and virtual/link/../payload:", a.totals, b.totals);
            process.exit(1);
        }
    ' "$j_phys" "$j_virt"
    echo "  [ok] Acyclic symlink-plus-.. target path matched direct physical audit (2 binaries, identical sizes)"

    # 8. Regression test: magic-byte inspection error (od exiting 2 on one binary in a mixed
    #    package containing another clean ELF) MUST fail closed instead of skipping the binary!
    mkdir -p "$tmp/mixed-od-fail" "$tmp/wrap-bin"
    cp "$clean_bin" "$tmp/mixed-od-fail/demo"
    if [ "$(uname -s)" = "Linux" ] && command -v gcc >/dev/null 2>&1; then
        printf 'int dummy_wk(void) { return 1; }\n' > "$tmp/wk.c"
        printf 'extern int dummy_wk(void); int main(void) { return dummy_wk(); }\n' > "$tmp/bad.c"
        gcc -shared -fPIC -Wl,-soname,libwebkit2gtk-4.1.so.0 "$tmp/wk.c" -o "$tmp/libwebkit2gtk-4.1.so.0"
        gcc "$tmp/bad.c" -L"$tmp" -Wl,--no-as-needed -l:libwebkit2gtk-4.1.so.0 -Wl,-rpath,"$tmp" -o "$tmp/mixed-od-fail/bad_webkit"
        # Baseline: real od catches bad_webkit and rejects the mixed package.
        if "$0" --kind desktop --name mixed-real-od "$tmp/mixed-od-fail" >/dev/null 2>&1; then
            echo "SELF-TEST FAILED: mixed package with WebKit ELF passed under real od" >&2
            return 1
        fi
    else
        cp "$clean_bin" "$tmp/mixed-od-fail/bad_webkit"
    fi
    local real_od
    real_od="$(command -v od)"
    cat > "$tmp/wrap-bin/od" <<EOF
#!/bin/sh
for arg in "\$@"; do
    case "\$arg" in
        *bad_webkit) exit 2 ;;
    esac
done
exec "$real_od" "\$@"
EOF
    chmod +x "$tmp/wrap-bin/od"
    if PATH="$tmp/wrap-bin:$PATH" bash "$0" --kind desktop --name mixed-od-fail "$tmp/mixed-od-fail" >/dev/null 2>&1; then
        echo "SELF-TEST FAILED: od failure (exit 2) on bad_webkit inside mixed package was skipped instead of failing closed!" >&2
        return 1
    fi
    echo "  [ok] Mixed-package od failure (exit 2) failed closed instead of skipping forbidden ELF"

    echo "SELF-TEST PASSED: all run-size-audit.sh regression checks succeeded."
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --self-test)
            SELF_TEST=1
            shift
            ;;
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

if [ "$SELF_TEST" -eq 1 ]; then
    run_self_test
    exit 0
fi

if [ -z "$TARGET_PATH" ] && [ "$#" -gt 0 ]; then
    TARGET_PATH="$1"
fi

if [ -z "$TARGET_PATH" ]; then
    echo "ERROR: target file or directory is required" >&2
    usage >&2
    exit 2
fi

if [ -L "$TARGET_PATH" ] && [ ! -e "$TARGET_PATH" ]; then
    echo "ERROR: dangling symlink target: $TARGET_PATH" >&2
    exit 2
fi

if [ ! -e "$TARGET_PATH" ]; then
    echo "ERROR: target file or directory not found: $TARGET_PATH" >&2
    usage >&2
    exit 2
fi

if [ "$TARGET_PATH" != "/" ]; then
    TARGET_PATH="${TARGET_PATH%/}"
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
cleanup_work() {
    if [ -n "${TMPDIR_WORK:-}" ] && [ -d "$TMPDIR_WORK" ]; then
        rm -rf "$TMPDIR_WORK"
    fi
}
trap cleanup_work EXIT

FILES=()
if [ -f "$TARGET_PATH" ]; then
    if [ ! -r "$TARGET_PATH" ]; then
        echo "ERROR: unreadable target file: $(basename "$TARGET_PATH")" >&2
        exit 2
    fi
    FILES=("$TARGET_PATH")
elif [ -d "$TARGET_PATH" ]; then
    if [ ! -r "$TARGET_PATH" ] || [ ! -x "$TARGET_PATH" ]; then
        echo "ERROR: unreadable target directory: $(basename "$TARGET_PATH")" >&2
        exit 2
    fi

    # 1. Traverse directory fail-closed using explicit (st_dev, st_ino) active ancestor tracking
    #    in python3 so macOS and Linux identically reject ancestor cycles, nested cycles, dangling
    #    symlinks, symlink loops, unreadable directories/files, and non-regular entries with exit 2
    #    and zero JSON output (macOS BSD `find -L` does not reliably exit non-zero on cycles).
    if ! command -v python3 >/dev/null 2>&1; then
        echo "ERROR: required tool 'python3' missing for cycle-safe directory traversal" >&2
        exit 2
    fi

    FILES_SORTED="$TMPDIR_WORK/files_sorted.nul"
    if ! python3 - "$TARGET_PATH" > "$FILES_SORTED" <<'PY'
import errno
import os
import stat
import sys

target_b = os.fsencode(sys.argv[1])


def display_rel(p_b):
    try:
        rel_b = os.path.relpath(p_b, target_b)
    except ValueError:
        rel_b = os.path.basename(p_b)
    return os.fsdecode(rel_b)


def fail(msg):
    sys.stderr.write(f"ERROR: {msg}\n")
    sys.exit(2)


try:
    root_st = os.stat(target_b)
except OSError as exc:
    fail(f"cannot stat target directory ({exc.strerror or exc})")

if not stat.S_ISDIR(root_st.st_mode):
    fail("target path is not a directory")

root_id = (root_st.st_dev, root_st.st_ino)
ancestors = {root_id}


def seed_parent_ancestors(start_b):
    cur = start_b
    while True:
        parent = os.path.dirname(cur)
        if not parent or parent == cur:
            break
        try:
            p_st = os.stat(parent)
            ancestors.add((p_st.st_dev, p_st.st_ino))
        except OSError:
            break
        cur = parent


# Seed strictly resolved filesystem ancestors of os.path.realpath(target_b)
# (never lexical os.path.abspath(target_b)) so real ancestor loops such as
# `loop -> ..` fail closed immediately without falsely flagging acyclic
# symlink-plus-`..` target paths.
try:
    seed_parent_ancestors(os.path.realpath(target_b))
except OSError:
    pass

files = []
stack = [("enter", target_b, root_id, True)]

while stack:
    action, cur_b, dir_id, is_root = stack.pop()
    if action == "leave":
        ancestors.remove(dir_id)
        continue

    if not is_root:
        if dir_id in ancestors:
            fail(f"symlink cycle detected at: {display_rel(cur_b)}")
        ancestors.add(dir_id)
        stack.append(("leave", b"", dir_id, False))

    try:
        # Stat "." inside cur_b to require search (+x) permission even on empty directories.
        os.stat(os.path.join(cur_b, b"."))
        entries = list(os.scandir(cur_b))
    except OSError as exc:
        fail(f"unreadable directory during traversal: {display_rel(cur_b)} ({exc.strerror or exc})")

    entries.sort(key=lambda e: e.name)
    child_dirs = []
    for entry in entries:
        entry_b = entry.path
        try:
            lst = os.lstat(entry_b)
        except OSError as exc:
            fail(f"cannot lstat entry: {display_rel(entry_b)} ({exc.strerror or exc})")
        is_link = stat.S_ISLNK(lst.st_mode)
        try:
            st = os.stat(entry_b)
        except OSError as exc:
            if is_link:
                if exc.errno == errno.ELOOP:
                    fail(f"symlink loop encountered: {display_rel(entry_b)}")
                fail(f"dangling or unreadable symlink: {display_rel(entry_b)} ({exc.strerror or exc})")
            fail(f"cannot stat entry: {display_rel(entry_b)} ({exc.strerror or exc})")

        mode = st.st_mode
        if stat.S_ISDIR(mode):
            child_id = (st.st_dev, st.st_ino)
            if child_id in ancestors:
                fail(f"symlink cycle detected at: {display_rel(entry_b)}")
            child_dirs.append((entry_b, child_id))
        elif stat.S_ISREG(mode):
            try:
                with open(entry_b, "rb"):
                    pass
            except OSError as exc:
                fail(f"unreadable file inside target directory: {display_rel(entry_b)} ({exc.strerror or exc})")
            files.append(entry_b)
        else:
            fail(f"unsupported non-regular filesystem entry: {display_rel(entry_b)}")

    for child_b, child_id in reversed(child_dirs):
        stack.append(("enter", child_b, child_id, False))

files.sort()
out = sys.stdout.buffer
for f_b in files:
    out.write(f_b + b"\0")
PY
    then
        exit 2
    fi

    while IFS= read -r -d '' f; do
        FILES+=("$f")
    done < "$FILES_SORTED"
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
packaged_files=()
packaged_rel_files=()
file_entries_json=()

for f in "${FILES[@]}"; do
    sz="$(file_size_bytes "$f")"
    installed_bytes=$((installed_bytes + sz))
    rel_name="$(basename "$f")"
    if [ -d "$TARGET_PATH" ]; then
        rel_name="${f#"$TARGET_PATH"/}"
    fi
    is_debug_sidecar=0
    if is_debug_sidecar_path "$rel_name"; then
        is_debug_sidecar=1
    fi
    if [ "$is_debug_sidecar" -eq 0 ]; then
        packaged_bytes=$((packaged_bytes + sz))
        packaged_files+=("$f")
        packaged_rel_files+=("$rel_name")
        if [ "$KIND" = "desktop" ]; then
            native_rc=0
            is_native_binary "$f" || native_rc=$?
            if [ "$native_rc" -eq 0 ]; then
                native_bins+=("$f")
            elif [ "$native_rc" -ne 1 ]; then
                echo "ERROR: magic-byte inspection failed for $(basename "$f") (exit $native_rc); failing closed" >&2
                exit 2
            fi
        fi
    fi
    file_entries_json+=("{\"path\":\"$(json_escape "$rel_name")\",\"bytes\":${sz},\"mb\":$(bytes_to_decimal_mb "$sz"),\"debug_sidecar\":$([ "$is_debug_sidecar" -eq 1 ] && printf 'true' || printf 'false')}")
done

if [ "${#packaged_files[@]}" -eq 0 ]; then
    echo "ERROR: no non-debug packaged payload files found under $TARGET_PATH" >&2
    exit 2
fi

# Build the compression input stream from the EXACT non-debug packaged file set
# (dereferencing symlinks cleanly so download sizes match packaged_bytes).
PAYLOAD_STREAM="$TMPDIR_WORK/payload.bin"
if [ -f "$TARGET_PATH" ]; then
    cat "$TARGET_PATH" > "$PAYLOAD_STREAM"
else
    STAGED_DIR="$TMPDIR_WORK/staged"
    mkdir -p "$STAGED_DIR"
    idx=0
    for src_file in "${packaged_files[@]}"; do
        rel="${packaged_rel_files[$idx]}"
        dst="$STAGED_DIR/$rel"
        mkdir -p "$(dirname "$dst")"
        cp -L "$src_file" "$dst"
        idx=$((idx + 1))
    done
    tar -cf "$PAYLOAD_STREAM" -C "$STAGED_DIR" .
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

# Run fail-closed no-webview dependency audit for desktop targets.
# A desktop payload with ZERO inspectable native binaries fails closed!
webview_executed="false"
webview_passed="true"
webview_reason="null"
webview_checked="${#native_bins[@]}"
if [ "$KIND" = "desktop" ] && [ "$SKIP_WEBVIEW_AUDIT" -eq 0 ]; then
    if [ ! -x "$NO_WEBVIEW_AUDIT" ]; then
        echo "ERROR: no-webview audit script missing or not executable: $NO_WEBVIEW_AUDIT" >&2
        exit 2
    fi
    webview_executed="true"
    if [ "${#native_bins[@]}" -eq 0 ]; then
        webview_passed="false"
        webview_reason="\"no_inspectable_native_binaries\""
    else
        if ! "$NO_WEBVIEW_AUDIT" --json "${native_bins[@]}" >/dev/null 2>&1; then
            webview_passed="false"
            webview_reason="\"forbidden_webview_dependency_or_audit_error\""
        fi
    fi
elif [ "$KIND" = "desktop" ] && [ "$SKIP_WEBVIEW_AUDIT" -eq 1 ]; then
    webview_passed="false"
    webview_reason="\"audit_skipped\""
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

release_eligible="true"
if [ "$KIND" = "desktop" ] && [ "$webview_passed" != "true" ]; then
    release_eligible="false"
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
    printf '  "release_eligible": %s,\n' "$release_eligible"
    printf '  "unit_system": "decimal_mb (1 MB = 1,000,000 bytes)",\n'
    printf '  "environment": {\n'
    printf '    "os": "%s",\n' "$(json_escape "$os_name")"
    printf '    "arch": "%s"\n' "$(json_escape "$arch_name")"
    printf '  },\n'
    printf '  "totals": {\n'
    printf '    "file_count": %d,\n' "${#FILES[@]}"
    printf '    "packaged_file_count": %d,\n' "${#packaged_files[@]}"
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
    printf '    "checked_binaries": %d,\n' "$webview_checked"
    printf '    "failure_reason": %s\n' "$webview_reason"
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
    echo "ERROR: no-webview dependency audit FAILED for $NAME ($webview_reason)" >&2
    exit 1
fi
