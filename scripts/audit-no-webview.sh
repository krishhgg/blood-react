#!/usr/bin/env bash
# audit-no-webview.sh — Fail-closed binary dependency audit ensuring no
# Chromium, Electron, CEF, WebKit, WebView2, WKWebView, or libwebkit runtime
# is linked into a Blood React native binary or shared library.
#
# Usage:
#   scripts/audit-no-webview.sh [--json] [--format auto|macho|elf|pe] <binary> [...]
#   scripts/audit-no-webview.sh --self-test
set -euo pipefail

# Case-insensitive extended regex matching forbidden browser/webview engines.
# Intentionally avoids broad substrings that could false-positive on normal
# OS graphics/audio/system libraries.
FORBIDDEN_REGEX='(chromium|chrome_elf|libchrome|electron|libcef|chromium embedded framework|cef\.framework|cef\.dll|webkit|wkwebview|webview2|embeddedbrowserwebview|mshtml\.dll|edgehtml\.dll|webenginecore|webenginewidgets|qt[0-9]*webengine|javascriptcoregtk|nwjs|libnw\.)'

JSON_OUTPUT=0
FORMAT_OVERRIDE="auto"
SELF_TEST=0

usage() {
    cat <<'EOF'
Usage:
  scripts/audit-no-webview.sh [--json] [--format auto|macho|elf|pe] <binary> [...]
  scripts/audit-no-webview.sh --self-test

Inspects native binary dynamic imports:
  - Mach-O: otool -L (or llvm-objdump --macho --dylibs-used)
  - ELF:    readelf -dW (plus ldd when inspecting native dynamic binaries)
  - PE:     llvm-objdump -p (or objdump -p)

Fails closed (non-zero exit) if:
  - Any forbidden browser/webview library is linked (Chromium, Electron, CEF,
    WebKit, WKWebView, WebView2, libwebkit, QtWebEngine, MSHTML/EdgeHTML).
  - A target file is missing, unreadable, empty, or of an unrecognized format.
  - Required platform inspection tools are unavailable or return an error.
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

detect_format() {
    local path="$1"
    if [ "$FORMAT_OVERRIDE" != "auto" ]; then
        printf '%s' "$FORMAT_OVERRIDE"
        return 0
    fi
    local magic
    magic="$(od -An -tx1 -N4 "$path" 2>/dev/null | tr -d ' \t\r\n' | tr 'A-F' 'a-f')"
    case "$magic" in
        7f454c46)
            printf 'elf'
            ;;
        feedface|cefaedfe|feedfacf|cffaedfe|cafebabe|bebafeca|cafebabf|bfbafeca)
            printf 'macho'
            ;;
        4d5a*)
            printf 'pe'
            ;;
        *)
            printf 'unknown'
            ;;
    esac
}

extract_macho_deps() {
    local path="$1"
    local raw
    if command -v otool >/dev/null 2>&1; then
        raw="$(otool -L "$path")" || return 1
        printf '%s\n' "$raw" | awk 'NR > 1 { print $1 }'
        return 0
    elif command -v llvm-objdump >/dev/null 2>&1; then
        raw="$(llvm-objdump --macho --dylibs-used "$path")" || return 1
        printf '%s\n' "$raw" | awk 'NR > 1 { print $1 }'
        return 0
    else
        echo "ERROR: neither otool nor llvm-objdump is available to inspect Mach-O binary: $path" >&2
        return 2
    fi
}

extract_elf_deps() {
    local path="$1"
    local deps=""
    local has_tool=0

    if command -v readelf >/dev/null 2>&1; then
        has_tool=1
        # Validate ELF header first so truncated/corrupt files fail closed.
        readelf -h "$path" >/dev/null 2>&1 || return 1
        local dyn_out
        dyn_out="$(readelf -dW "$path" 2>&1)" || return 1
        local direct
        direct="$(printf '%s\n' "$dyn_out" | sed -nE 's/.*\(NEEDED\)[[:space:]]+Shared library:[[:space:]]+\[([^]]+)\].*/\1/p')"
        if [ -n "$direct" ]; then
            deps+="${direct}"$'\n'
        fi
    elif command -v objdump >/dev/null 2>&1; then
        has_tool=1
        local obj_out
        obj_out="$(objdump -p "$path" 2>&1)" || return 1
        local direct
        direct="$(printf '%s\n' "$obj_out" | awk '$1 == "NEEDED" { print $2 }')"
        if [ -n "$direct" ]; then
            deps+="${direct}"$'\n'
        fi
    fi

    if [ "$has_tool" -eq 0 ]; then
        echo "ERROR: neither readelf nor objdump is available to inspect ELF binary: $path" >&2
        return 2
    fi

    # Also inspect transitive runtime libraries with ldd when possible on the
    # native host architecture (ignore ldd failure for static or cross-arch ELFs
    # where readelf already succeeded).
    if command -v ldd >/dev/null 2>&1; then
        local ldd_out=""
        if ldd_out="$(ldd "$path" 2>/dev/null)"; then
            local trans
            trans="$(printf '%s\n' "$ldd_out" | awk '
                /=>/ {
                    print $1
                    if ($3 ~ /^\//) print $3
                    next
                }
                /^[[:space:]]*\// { print $1 }
            ')"
            if [ -n "$trans" ]; then
                deps+="${trans}"$'\n'
            fi
        fi
    fi

    printf '%s' "$deps" | awk 'NF && !seen[$0]++'
}

extract_pe_deps() {
    local path="$1"
    local raw=""
    if command -v llvm-objdump >/dev/null 2>&1; then
        raw="$(llvm-objdump -p "$path" 2>&1)" || return 1
    elif command -v objdump >/dev/null 2>&1; then
        raw="$(objdump -p "$path" 2>&1)" || return 1
    else
        echo "ERROR: neither llvm-objdump nor objdump is available to inspect PE binary: $path" >&2
        return 2
    fi
    printf '%s\n' "$raw" | sed -nE 's/^[[:space:]]*DLL Name:[[:space:]]+(.+)$/\1/p' | awk 'NF && !seen[$0]++'
}

# Parse normalized import lists from raw tool output (used by self-tests across formats).
parse_mock_output() {
    local fmt="$1"
    case "$fmt" in
        macho)
            awk 'NR > 1 { print $1 }'
            ;;
        elf)
            sed -nE '
                s/.*\(NEEDED\)[[:space:]]+Shared library:[[:space:]]+\[([^]]+)\].*/\1/p
                s/^[[:space:]]*([^[:space:]]+)[[:space:]]+=>[[:space:]]+([^[:space:]]+).*/\1\n\2/p
            ' | awk 'NF && !seen[$0]++'
            ;;
        pe)
            sed -nE 's/^[[:space:]]*DLL Name:[[:space:]]+(.+)$/\1/p' | awk 'NF && !seen[$0]++'
            ;;
        *)
            return 1
            ;;
    esac
}

find_forbidden_in_list() {
    local list="$1"
    if [ -z "$list" ]; then
        return 0
    fi
    printf '%s\n' "$list" | grep -iE "$FORBIDDEN_REGEX" || true
}

audit_one() {
    local path="$1"
    if [ ! -f "$path" ] || [ ! -r "$path" ] || [ ! -s "$path" ]; then
        echo "FAIL: unreadable, missing, or empty file: $path" >&2
        return 1
    fi

    local fmt
    fmt="$(detect_format "$path")"
    if [ "$fmt" = "unknown" ]; then
        echo "FAIL: unrecognized binary format (expected Mach-O, ELF, or PE): $path" >&2
        return 1
    fi

    local deps=""
    case "$fmt" in
        macho) deps="$(extract_macho_deps "$path")" || return 1 ;;
        elf)   deps="$(extract_elf_deps "$path")"   || return 1 ;;
        pe)    deps="$(extract_pe_deps "$path")"    || return 1 ;;
        *)
            echo "FAIL: unsupported format '$fmt' for $path" >&2
            return 1
            ;;
    esac

    local dep_count=0
    if [ -n "$deps" ]; then
        dep_count="$(printf '%s\n' "$deps" | wc -l | tr -d ' ')"
    fi

    local hits
    hits="$(find_forbidden_in_list "$deps")"
    if [ -n "$hits" ]; then
        if [ "$JSON_OUTPUT" -eq 0 ]; then
            echo "FAIL [$fmt] $path: forbidden browser/webview dependencies linked:" >&2
            printf '%s\n' "$hits" | sed 's/^/  - /' >&2
        fi
        printf '%s\t%s\t%s\t%s\n' "FAIL" "$fmt" "$dep_count" "$(printf '%s' "$hits" | tr '\n' ',' | sed 's/,$//')"
        return 1
    fi

    if [ "$JSON_OUTPUT" -eq 0 ]; then
        echo "PASS [$fmt] $path ($dep_count dynamic imports inspected; 0 forbidden)"
    fi
    printf '%s\t%s\t%s\t%s\n' "PASS" "$fmt" "$dep_count" ""
    return 0
}

SELF_TEST_TMPDIR=""

cleanup_self_test() {
    if [ -n "${SELF_TEST_TMPDIR:-}" ] && [ -d "$SELF_TEST_TMPDIR" ]; then
        rm -rf "$SELF_TEST_TMPDIR"
    fi
}

run_self_test() {
    echo "Running audit-no-webview.sh self-test..."
    SELF_TEST_TMPDIR="$(mktemp -d)"
    local tmpdir="$SELF_TEST_TMPDIR"
    trap cleanup_self_test EXIT

    # 1. Mock Mach-O clean pass
    local macho_clean
    macho_clean="$(printf '/app/Demo:\n\t/System/Library/Frameworks/Metal.framework/Versions/A/Metal (compatibility version 1.0.0)\n\t/System/Library/Frameworks/AppKit.framework/Versions/C/AppKit (compatibility version 45.0.0)\n\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0)\n' | parse_mock_output macho)"
    if [ -n "$(find_forbidden_in_list "$macho_clean")" ]; then
        echo "SELF-TEST FAILED: clean Mach-O fixture triggered false positive" >&2
        return 1
    fi

    # 2. Mock Mach-O forbidden catches (WebKit, WKWebView, Electron, CEF)
    for bad in \
        "/System/Library/Frameworks/WebKit.framework/Versions/A/WebKit" \
        "@rpath/WKWebViewBridge.framework/WKWebViewBridge" \
        "@rpath/Electron Framework.framework/Electron Framework" \
        "@rpath/Chromium Embedded Framework.framework/Chromium Embedded Framework"; do
        local parsed hits
        parsed="$(printf '/app/Bad:\n\t%s (compatibility version 1.0.0)\n' "$bad" | parse_mock_output macho)"
        hits="$(find_forbidden_in_list "$parsed")"
        if [ -z "$hits" ]; then
            echo "SELF-TEST FAILED: Mach-O fixture missed forbidden dep: $bad" >&2
            return 1
        fi
    done

    # 3. Mock ELF forbidden catches (libwebkit2gtk, libwebkitgtk, libcef, QtWebEngine)
    for bad in \
        "libwebkit2gtk-4.1.so.0" \
        "libwebkitgtk-6.0.so.4" \
        "libcef.so" \
        "libQt6WebEngineCore.so.6" \
        "libjavascriptcoregtk-4.1.so.0"; do
        local parsed hits
        parsed="$(printf ' 0x0000000000000001 (NEEDED)             Shared library: [%s]\n' "$bad" | parse_mock_output elf)"
        hits="$(find_forbidden_in_list "$parsed")"
        if [ -z "$hits" ]; then
            echo "SELF-TEST FAILED: ELF fixture missed forbidden dep: $bad" >&2
            return 1
        fi
    done

    # 4. Mock PE clean pass + forbidden catches (WebView2, CEF, Chromium, MSHTML/EdgeHTML)
    local pe_clean
    pe_clean="$(printf '    DLL Name: d3d12.dll\n    DLL Name: dxgi.dll\n    DLL Name: dwrite.dll\n    DLL Name: USER32.dll\n' | parse_mock_output pe)"
    if [ -n "$(find_forbidden_in_list "$pe_clean")" ]; then
        echo "SELF-TEST FAILED: clean PE fixture triggered false positive" >&2
        return 1
    fi
    for bad in \
        "WebView2Loader.dll" \
        "libcef.dll" \
        "chrome_elf.dll" \
        "mshtml.dll" \
        "edgehtml.dll"; do
        local parsed hits
        parsed="$(printf '    DLL Name: USER32.dll\n    DLL Name: %s\n' "$bad" | parse_mock_output pe)"
        hits="$(find_forbidden_in_list "$parsed")"
        if [ -z "$hits" ]; then
            echo "SELF-TEST FAILED: PE fixture missed forbidden dep: $bad" >&2
            return 1
        fi
    done

    # 5. Real host binary pass check (/bin/true or /usr/bin/true)
    local clean_bin=""
    for cand in /bin/true /usr/bin/true /usr/bin/env; do
        if [ -f "$cand" ] && [ -r "$cand" ]; then
            clean_bin="$cand"
            break
        fi
    done
    if [ -z "$clean_bin" ]; then
        echo "SELF-TEST FAILED: no standard host clean binary found" >&2
        return 1
    fi
    if ! audit_one "$clean_bin" >/dev/null; then
        echo "SELF-TEST FAILED: clean host binary rejected: $clean_bin" >&2
        return 1
    fi

    # 6. Real compiled ELF test (clean binary passes; binary linked against dummy libwebkit2gtk fails)
    if [ "$(uname -s)" = "Linux" ] && command -v gcc >/dev/null 2>&1; then
        cat > "$tmpdir/dummy_webkit.c" <<'EOF'
int dummy_webkit_sym(void) { return 42; }
EOF
        cat > "$tmpdir/app_clean.c" <<'EOF'
int main(void) { return 0; }
EOF
        cat > "$tmpdir/app_webkit.c" <<'EOF'
extern int dummy_webkit_sym(void);
int main(void) { return dummy_webkit_sym() == 42 ? 0 : 1; }
EOF
        gcc -shared -fPIC -Wl,-soname,libwebkit2gtk-4.1.so.0 "$tmpdir/dummy_webkit.c" -o "$tmpdir/libwebkit2gtk-4.1.so.0"
        gcc "$tmpdir/app_clean.c" -o "$tmpdir/app_clean"
        gcc "$tmpdir/app_webkit.c" -L"$tmpdir" -Wl,--no-as-needed -l:libwebkit2gtk-4.1.so.0 -Wl,-rpath,"$tmpdir" -o "$tmpdir/app_webkit"

        if ! audit_one "$tmpdir/app_clean" >/dev/null; then
            echo "SELF-TEST FAILED: compiled clean ELF binary was rejected" >&2
            return 1
        fi
        if audit_one "$tmpdir/app_webkit" >/dev/null 2>&1; then
            echo "SELF-TEST FAILED: compiled ELF binary linked to libwebkit2gtk-4.1.so.0 was NOT rejected" >&2
            return 1
        fi
        echo "  [ok] Real compiled ELF check: clean binary passed; dummy libwebkit2gtk-4.1.so.0 link rejected"
    fi

    # 7. Fail-closed checks: missing file and unknown/non-binary text file
    printf 'not a binary\n' > "$tmpdir/plain.txt"
    if audit_one "$tmpdir/plain.txt" >/dev/null 2>&1; then
        echo "SELF-TEST FAILED: plain text file was not rejected" >&2
        return 1
    fi
    if audit_one "$tmpdir/does-not-exist" >/dev/null 2>&1; then
        echo "SELF-TEST FAILED: missing file was not rejected" >&2
        return 1
    fi

    echo "SELF-TEST PASSED: all Mach-O, ELF, PE, real-binary, and fail-closed checks succeeded."
}

TARGETS=()
while [ "$#" -gt 0 ]; do
    case "$1" in
        --self-test)
            SELF_TEST=1
            shift
            ;;
        --json)
            JSON_OUTPUT=1
            shift
            ;;
        --format)
            shift
            if [ "$#" -eq 0 ]; then
                echo "ERROR: --format requires an argument (auto|macho|elf|pe)" >&2
                exit 2
            fi
            FORMAT_OVERRIDE="$1"
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        --)
            shift
            while [ "$#" -gt 0 ]; do
                TARGETS+=("$1")
                shift
            done
            ;;
        -*)
            echo "ERROR: unknown option: $1" >&2
            usage >&2
            exit 2
            ;;
        *)
            TARGETS+=("$1")
            shift
            ;;
    esac
done

if [ "$SELF_TEST" -eq 1 ]; then
    run_self_test
    exit 0
fi

if [ "${#TARGETS[@]}" -eq 0 ]; then
    usage >&2
    exit 2
fi

overall_status=0
json_items=()
for target in "${TARGETS[@]}"; do
    res=""
    if res="$(audit_one "$target")"; then
        IFS=$'\t' read -r st fmt cnt hits <<<"$res"
        json_items+=("{\"file\":\"$(json_escape "$(basename "$target")")\",\"format\":\"$(json_escape "$fmt")\",\"status\":\"PASS\",\"imports_inspected\":${cnt},\"forbidden\":[]}")
    else
        overall_status=1
        if [ -n "$res" ]; then
            IFS=$'\t' read -r st fmt cnt hits <<<"$res"
            forbidden_json="[]"
            if [ -n "$hits" ]; then
                forbidden_json="["
                IFS=',' read -ra hit_arr <<<"$hits"
                first=1
                for h in "${hit_arr[@]}"; do
                    [ "$first" -eq 1 ] || forbidden_json+=","
                    first=0
                    forbidden_json+="\"$(json_escape "$h")\""
                done
                forbidden_json+="]"
            fi
            json_items+=("{\"file\":\"$(json_escape "$(basename "$target")")\",\"format\":\"$(json_escape "$fmt")\",\"status\":\"FAIL\",\"imports_inspected\":${cnt},\"forbidden\":${forbidden_json}}")
        else
            json_items+=("{\"file\":\"$(json_escape "$(basename "$target")")\",\"format\":\"unknown\",\"status\":\"FAIL\",\"imports_inspected\":0,\"forbidden\":[\"audit_error\"]}")
        fi
    fi
done

if [ "$JSON_OUTPUT" -eq 1 ]; then
    passed_bool="true"
    [ "$overall_status" -eq 0 ] || passed_bool="false"
    printf '{"passed":%s,"checked":%d,"results":[' "$passed_bool" "${#TARGETS[@]}"
    first=1
    for item in "${json_items[@]}"; do
        [ "$first" -eq 1 ] || printf ','
        first=0
        printf '%s' "$item"
    done
    printf ']}\n'
fi

exit "$overall_status"
