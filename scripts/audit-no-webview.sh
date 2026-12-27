#!/usr/bin/env bash
# audit-no-webview.sh — Fail-closed binary dependency and imported-symbol audit
# ensuring no Chromium, Electron, CEF, WebKit, WebView2, WKWebView, or libwebkit
# runtime is linked (directly, transitively, delay-loaded, or via imported symbols)
# into a Blood React native binary or shared library.
#
# Usage:
#   scripts/audit-no-webview.sh [--json] [--format auto|macho|elf|pe] <binary> [...]
#   scripts/audit-no-webview.sh --self-test
set -euo pipefail

# Case-insensitive extended regex matching forbidden browser/webview libraries.
FORBIDDEN_LIB_REGEX='(chromium|chrome_elf|libchrome|electron|libcef|chromium embedded framework|cef\.framework|cef\.dll|webkit|wkwebview|webview2|embeddedbrowserwebview|mshtml\.dll|edgehtml\.dll|webenginecore|webenginewidgets|qt[0-9]*webengine|javascriptcoregtk|nwjs|libnw\.)'

# Case-insensitive extended regex matching forbidden imported/undefined symbol names
# even if linked via a renamed wrapper library or delay-load shim.
FORBIDDEN_SYM_REGEX='(CreateCoreWebView2Environment|CoreWebView2|WebView2Loader|cef_initialize|cef_execute_process|cef_browser_host|webkit_web_view_|webkit_settings_|webkit_user_content_manager_|OBJC_CLASS_\$_WKWebView|WKWebView|WKWebViewConfiguration|UIWebView|QtWebEngine|QWebEngineView|QWebEnginePage)'

JSON_OUTPUT=0
FORMAT_OVERRIDE="auto"
SELF_TEST=0

usage() {
    cat <<'EOF'
Usage:
  scripts/audit-no-webview.sh [--json] [--format auto|macho|elf|pe] <binary> [...]
  scripts/audit-no-webview.sh --self-test

Inspects native binary dynamic imports, delay-loaded imports, and imported symbols:
  - Mach-O: otool -L (or llvm-objdump --macho --dylibs-used) + nm -u / llvm-nm -u
  - ELF:    readelf -dW (+ ldd when native) + readelf -W --dyn-syms / nm -Du
  - PE:     llvm-readobj --coff-imports, direct PE32/PE32+ import + delay-import
            parser (python3), or objdump -p / llvm-objdump -p (failing closed if
            a non-empty Delay Import Directory cannot be enumerated)

Fails closed (non-zero exit) if:
  - Any forbidden browser/webview library or imported symbol is detected.
  - A target file is missing, unreadable, empty, or of an unrecognized format.
  - Any required core or platform inspection tool is missing or returns an error.
EOF
}

require_core_tools() {
    local missing=()
    local tool
    for tool in grep awk sed od tr wc; do
        if ! command -v "$tool" >/dev/null 2>&1; then
            missing+=("$tool")
        fi
    done
    if [ "${#missing[@]}" -gt 0 ]; then
        echo "ERROR: missing required audit tools: ${missing[*]}" >&2
        return 2
    fi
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

# Match lines against an extended regex, failing closed on any grep error (rc > 1)
# or missing grep binary. Only rc == 1 is treated as a clean non-match.
match_regex_fail_closed() {
    local regex="$1"
    local input="$2"
    [ -n "$input" ] || return 0
    if ! command -v grep >/dev/null 2>&1; then
        echo "ERROR: required tool 'grep' not found on PATH" >&2
        return 2
    fi
    local out=""
    local rc=0
    out="$(printf '%s\n' "$input" | grep -iE "$regex")" || rc=$?
    if [ "$rc" -eq 0 ]; then
        printf '%s\n' "$out"
        return 0
    elif [ "$rc" -eq 1 ]; then
        return 0
    else
        echo "ERROR: grep inspection failed with exit code $rc" >&2
        return 2
    fi
}

detect_format() {
    local path="$1"
    if [ "$FORMAT_OVERRIDE" != "auto" ]; then
        printf '%s' "$FORMAT_OVERRIDE"
        return 0
    fi
    local raw_magic magic
    raw_magic="$(od -An -tx1 -N4 "$path")" || return 2
    magic="$(printf '%s' "$raw_magic" | tr -d ' \t\r\n' | tr 'A-F' 'a-f')" || return 2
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
    local raw out
    if command -v otool >/dev/null 2>&1; then
        raw="$(otool -L "$path")" || return 2
    elif command -v llvm-objdump >/dev/null 2>&1; then
        raw="$(llvm-objdump --macho --dylibs-used "$path")" || return 2
    else
        echo "ERROR: neither otool nor llvm-objdump is available to inspect Mach-O binary: $path" >&2
        return 2
    fi
    out="$(printf '%s\n' "$raw" | awk 'NR > 1 { print $1 }')" || return 2
    printf '%s' "$out"
}

extract_macho_syms() {
    local path="$1"
    local raw out
    if command -v nm >/dev/null 2>&1; then
        raw="$(nm -u "$path")" || return 2
    elif command -v llvm-nm >/dev/null 2>&1; then
        raw="$(llvm-nm -u "$path")" || return 2
    else
        echo "ERROR: neither nm nor llvm-nm is available to inspect Mach-O symbols: $path" >&2
        return 2
    fi
    out="$(printf '%s\n' "$raw" | awk 'NF { print $NF }' | awk 'NF && !seen[$0]++')" || return 2
    printf '%s' "$out"
}

extract_elf_deps() {
    local path="$1"
    local deps=""
    local has_tool=0

    if command -v readelf >/dev/null 2>&1; then
        has_tool=1
        readelf -h "$path" >/dev/null 2>&1 || return 2
        local dyn_out
        dyn_out="$(readelf -dW "$path" 2>&1)" || return 2
        local direct
        direct="$(printf '%s\n' "$dyn_out" | sed -nE 's/.*\(NEEDED\)[[:space:]]+Shared library:[[:space:]]+\[([^]]+)\].*/\1/p')" || return 2
        if [ -n "$direct" ]; then
            deps+="${direct}"$'\n'
        fi
    elif command -v objdump >/dev/null 2>&1; then
        has_tool=1
        local obj_out
        obj_out="$(objdump -p "$path" 2>&1)" || return 2
        local direct
        direct="$(printf '%s\n' "$obj_out" | awk '$1 == "NEEDED" { print $2 }')" || return 2
        if [ -n "$direct" ]; then
            deps+="${direct}"$'\n'
        fi
    fi

    if [ "$has_tool" -eq 0 ]; then
        echo "ERROR: neither readelf nor objdump is available to inspect ELF binary: $path" >&2
        return 2
    fi

    # Also inspect transitive runtime libraries with ldd when possible on the
    # native host architecture (static or cross-arch ELFs rely on readelf above).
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
            ')" || return 2
            if [ -n "$trans" ]; then
                deps+="${trans}"$'\n'
            fi
        fi
    fi

    local deduped
    deduped="$(printf '%s' "$deps" | awk 'NF && !seen[$0]++')" || return 2
    printf '%s' "$deduped"
}

extract_elf_syms() {
    local path="$1"
    local raw=""
    local out=""
    if command -v readelf >/dev/null 2>&1; then
        raw="$(readelf -W --dyn-syms "$path" 2>&1)" || return 2
        # Collect imported (UND) and defined dynamic symbol names (strip @version suffix).
        out="$(printf '%s\n' "$raw" | awk '
            $1 ~ /^[0-9]+:$/ && NF >= 8 {
                sym = $8
                sub(/@.*/, "", sym)
                if (sym != "") print sym
            }
        ' | awk 'NF && !seen[$0]++')" || return 2
        printf '%s' "$out"
        return 0
    elif command -v nm >/dev/null 2>&1; then
        raw="$(nm -D --undefined-only "$path" 2>&1)" || return 2
        out="$(printf '%s\n' "$raw" | awk 'NF { sym = $NF; sub(/@.*/, "", sym); if (sym != "") print sym }' | awk 'NF && !seen[$0]++')" || return 2
        printf '%s' "$out"
        return 0
    elif command -v objdump >/dev/null 2>&1; then
        raw="$(objdump -T "$path" 2>&1)" || return 2
        out="$(printf '%s\n' "$raw" | awk '/\*UND\*/ && NF { sym = $NF; sub(/@.*/, "", sym); if (sym != "") print sym }' | awk 'NF && !seen[$0]++')" || return 2
        printf '%s' "$out"
        return 0
    else
        echo "ERROR: neither readelf, nm, nor objdump is available to inspect ELF symbols: $path" >&2
        return 2
    fi
}

# Parse normalized PE imports and symbols from llvm-readobj --coff-imports output.
# Prints tagged lines: "LIB:<name>" and "SYM:<name>".
parse_llvm_readobj_pe() {
    awk '
        /^[[:space:]]*Name:[[:space:]]+/ {
            val = $0
            sub(/^[[:space:]]*Name:[[:space:]]+/, "", val)
            sub(/[[:space:]]+$/, "", val)
            if (val != "") print "LIB:" val
            next
        }
        /^[[:space:]]*Symbol:[[:space:]]+/ {
            val = $0
            sub(/^[[:space:]]*Symbol:[[:space:]]+/, "", val)
            sub(/[[:space:]]+\(.*$/, "", val)
            sub(/[[:space:]]+$/, "", val)
            if (val != "") print "SYM:" val
            next
        }
    ' | awk 'NF && !seen[$0]++'
}

# Parse GNU objdump -p AND LLVM llvm-objdump -p output.
# Handles both 3-column GNU rows (<rva> <hint> <symbol>) and 2-column LLVM rows
# (<hint/ord> <symbol> under Hint/Ord Name). Fails closed (exit 3) if:
#   - a non-empty Delay Import Directory is present without enumerated delay DLLs, or
#   - a non-empty Import Directory / DLL import table yields zero parsed symbols/ordinals.
parse_objdump_pe() {
    awk '
        BEGIN {
            in_import_section = 0
            in_hint_table = 0
            in_delay_section = 0
            import_dir_nonempty = 0
            delay_dir_nonempty = 0
            import_dll_count = 0
            delay_dll_count = 0
            import_sym_count = 0
            import_ord_count = 0
        }
        # Match DataDirectory Entry 1 (Import Directory) with non-zero RVA or size
        /Entry[[:space:]]+1[[:space:]]+[0-9a-fA-F]+[[:space:]]+[0-9a-fA-F]+/ {
            if ($3 !~ /^0+$/ || $4 !~ /^0+$/) import_dir_nonempty = 1
        }
        /Import[[:space:]]+Directory/ && !/Delay/ {
            if ($0 ~ /0x[1-9a-fA-F]/ || $0 ~ /[1-9a-fA-F][0-9a-fA-F]*[[:space:]]+Import/) {
                import_dir_nonempty = 1
            }
        }
        # Match DataDirectory Entry d (13) Delay Import Directory with non-zero RVA or size
        /Entry[[:space:]]+d[[:space:]]+[0-9a-fA-F]+[[:space:]]+[0-9a-fA-F]+/ {
            if ($3 !~ /^0+$/ || $4 !~ /^0+$/) delay_dir_nonempty = 1
        }
        /Delay[[:space:]]+Import[[:space:]]+Directory/ {
            if ($0 ~ /0x[1-9a-fA-F]/ || $0 ~ /[1-9a-fA-F][0-9a-fA-F]*[[:space:]]+Delay Import/) {
                delay_dir_nonempty = 1
            }
        }
        /The Import Tables:|Import Tables:/ {
            in_import_section = 1
            in_delay_section = 0
            in_hint_table = 0
            next
        }
        /DelayImport|Delay-Load|Delay Import Tables|The Delay Import Tables/ {
            in_delay_section = 1
            in_import_section = 0
            in_hint_table = 0
            next
        }
        /^(Export Table|The Export Tables|Base Relocation|Resource Table|Sections:|SYMBOL TABLE:|DYNAMIC)/ {
            in_import_section = 0
            in_delay_section = 0
            in_hint_table = 0
            next
        }
        /^[[:space:]]*DLL Name:[[:space:]]+/ {
            val = $0
            sub(/^[[:space:]]*DLL Name:[[:space:]]+/, "", val)
            sub(/[[:space:]]+$/, "", val)
            if (val != "") {
                print "LIB:" val
                if (in_delay_section) {
                    delay_dll_count++
                } else {
                    import_dll_count++
                    in_import_section = 1
                }
                in_hint_table = 1
            }
            next
        }
        # GNU objdump -p delay import lines: "Name: Foo.dll" or "Module Name: Foo.dll"
        in_delay_section && /^[[:space:]]*(Name|Module Name):[[:space:]]+/ {
            val = $0
            sub(/^[[:space:]]*(Name|Module Name):[[:space:]]+/, "", val)
            sub(/[[:space:]]+$/, "", val)
            if (val != "") {
                print "LIB:" val
                delay_dll_count++
                in_hint_table = 1
            }
            next
        }
        # Column header lines inside import tables (LLVM: "Hint/Ord  Name", GNU: "vma:  Hint/Ord  Member-Name")
        /^[[:space:]]*(Hint\/Ord|vma:[[:space:]]+Hint)/ {
            in_hint_table = 1
            next
        }
        # Ordinal-only imports (e.g. "<none>" or "Import by ordinal")
        (in_hint_table || in_import_section || in_delay_section) && (/<none>|Import by ordinal|\(ordinal/) {
            import_ord_count++
            next
        }
        # 3-column GNU objdump -p symbol rows: "<hex_addr>  <hint>  <SymbolName>"
        /^[[:space:]]+[0-9a-fA-F]+[[:space:]]+[0-9a-fA-F]+[[:space:]]+[A-Za-z_@?][A-Za-z0-9_@?$.-]+$/ {
            print "SYM:" $3
            import_sym_count++
            next
        }
        # 2-column LLVM llvm-objdump -p symbol rows: "<hint/ord>  <SymbolName>"
        (in_hint_table || in_import_section || in_delay_section) && NF == 2 && $1 ~ /^[0-9a-fA-F]+$/ && $2 ~ /^[A-Za-z_@?][A-Za-z0-9_@?$.-]+$/ {
            if ($2 !~ /^(Name|Ordinal|Hint|DLL|Table|Directory|Section|Entry|Time|Forwarder)$/) {
                print "SYM:" $2
                import_sym_count++
            }
            next
        }
        END {
            if (delay_dir_nonempty && delay_dll_count == 0) {
                print "ERROR: PE contains non-empty Delay Import Directory that objdump cannot enumerate" > "/dev/stderr"
                exit 3
            }
            if (import_dir_nonempty && import_dll_count == 0) {
                print "ERROR: PE Import Directory present but zero DLL names were parsed" > "/dev/stderr"
                exit 3
            }
            if ((import_dir_nonempty || import_dll_count > 0) && import_sym_count == 0 && import_ord_count == 0) {
                print "ERROR: PE Import Directory present but zero imported symbols or ordinals were parsed" > "/dev/stderr"
                exit 3
            }
        }
    ' | awk 'NF && !seen[$0]++'
}

# Direct zero-dependency PE32/PE32+ Import + Delay-Import table inspector via python3.
# Reads DataDirectory[1] (Import) and DataDirectory[13] (Delay Import) and prints
# tagged lines: "LIB:<dll>" and "SYM:<symbol>". Fails closed on malformed PE structures.
extract_pe_python() {
    local path="$1"
    python3 - "$path" <<'PY'
import struct, sys

data = open(sys.argv[1], "rb").read()
if len(data) < 64 or data[:2] != b"MZ":
    sys.stderr.write("ERROR: invalid PE MZ header\n")
    sys.exit(2)

pe_off = struct.unpack_from("<I", data, 0x3C)[0]
if pe_off + 24 > len(data) or data[pe_off:pe_off + 4] != b"PE\x00\x00":
    sys.stderr.write("ERROR: invalid PE signature\n")
    sys.exit(2)

_, num_sections, _, _, _, opt_hdr_size, _ = struct.unpack_from("<HHIIIHH", data, pe_off + 4)
opt_off = pe_off + 24
if opt_off + opt_hdr_size > len(data) or opt_hdr_size < 96:
    sys.stderr.write("ERROR: truncated PE optional header\n")
    sys.exit(2)

magic = struct.unpack_from("<H", data, opt_off)[0]
if magic == 0x10B:
    is_pe64 = False
    image_base = struct.unpack_from("<I", data, opt_off + 28)[0]
    dd_count = struct.unpack_from("<I", data, opt_off + 92)[0]
    dd_off = opt_off + 96
elif magic == 0x20B:
    is_pe64 = True
    image_base = struct.unpack_from("<Q", data, opt_off + 24)[0]
    dd_count = struct.unpack_from("<I", data, opt_off + 108)[0]
    dd_off = opt_off + 112
else:
    sys.stderr.write(f"ERROR: unsupported PE optional header magic 0x{magic:x}\n")
    sys.exit(2)

sec_off = opt_off + opt_hdr_size
sections = []
for i in range(num_sections):
    off = sec_off + i * 40
    if off + 40 > len(data):
        sys.stderr.write("ERROR: truncated PE section table\n")
        sys.exit(2)
    vsize, vaddr, rsize, rptr = struct.unpack_from("<IIII", data, off + 8)
    sections.append((vaddr, max(vsize, rsize), rptr, rsize))

def rva_to_off(rva):
    if rva == 0:
        return None
    for vaddr, span, rptr, rsize in sections:
        if vaddr <= rva < vaddr + span:
            delta = rva - vaddr
            if delta < rsize and rptr + delta < len(data):
                return rptr + delta
    return None

def read_cstr(off):
    if off is None or off >= len(data):
        return None
    end = data.find(b"\x00", off)
    if end == -1:
        return None
    return data[off:end].decode("utf-8", errors="replace")

def read_thunks(thunk_rva, va_mode=False):
    syms = []
    if thunk_rva == 0:
        return syms
    rva = (thunk_rva - image_base) if (va_mode and thunk_rva >= image_base) else thunk_rva
    off = rva_to_off(rva)
    if off is None:
        sys.stderr.write(f"ERROR: unmapped PE thunk table RVA 0x{rva:x}\n")
        sys.exit(2)
    step = 8 if is_pe64 else 4
    ord_mask = (1 << 63) if is_pe64 else (1 << 31)
    fmt = "<Q" if is_pe64 else "<I"
    while off + step <= len(data):
        val = struct.unpack_from(fmt, data, off)[0]
        if val == 0:
            break
        if (val & ord_mask) == 0:
            entry_rva = (val - image_base) if (va_mode and val >= image_base) else val
            name_off = rva_to_off(entry_rva)
            if name_off is not None and name_off + 2 < len(data):
                s = read_cstr(name_off + 2)
                if s:
                    syms.append(s)
        off += step
    return syms

def get_dd(idx):
    if idx >= dd_count or dd_off + (idx + 1) * 8 > opt_off + opt_hdr_size:
        return (0, 0)
    return struct.unpack_from("<II", data, dd_off + idx * 8)

libs = []
syms = []

# DataDirectory[1]: Normal Import Directory (20-byte IMAGE_IMPORT_DESCRIPTOR)
imp_rva, imp_size = get_dd(1)
if imp_rva != 0 and imp_size != 0:
    off = rva_to_off(imp_rva)
    if off is None:
        sys.stderr.write("ERROR: unmapped PE Import Directory\n")
        sys.exit(2)
    while off + 20 <= len(data):
        orig_first, _, _, name_rva, first_thunk = struct.unpack_from("<IIIII", data, off)
        if orig_first == 0 and name_rva == 0 and first_thunk == 0:
            break
        dll = read_cstr(rva_to_off(name_rva))
        if not dll:
            sys.stderr.write("ERROR: unmapped PE Import DLL name\n")
            sys.exit(2)
        libs.append(dll)
        syms.extend(read_thunks(orig_first or first_thunk, va_mode=False))
        off += 20

# DataDirectory[13]: Delay Import Directory (32-byte ImgDelayDescr)
dimp_rva, dimp_size = get_dd(13)
if dimp_rva != 0 and dimp_size != 0:
    off = rva_to_off(dimp_rva)
    if off is None:
        sys.stderr.write("ERROR: unmapped PE Delay Import Directory\n")
        sys.exit(2)
    count = 0
    while off + 32 <= len(data):
        attrs, name_val, _, _, int_val, _, _, _ = struct.unpack_from("<IIIIIIII", data, off)
        if attrs == 0 and name_val == 0 and int_val == 0:
            break
        va_mode = (attrs & 1) == 0
        name_rva = (name_val - image_base) if (va_mode and name_val >= image_base) else name_val
        dll = read_cstr(rva_to_off(name_rva))
        if not dll:
            sys.stderr.write("ERROR: unmapped PE Delay Import DLL name\n")
            sys.exit(2)
        libs.append(dll)
        syms.extend(read_thunks(int_val, va_mode=va_mode))
        count += 1
        off += 32
    if count == 0:
        sys.stderr.write("ERROR: non-empty PE Delay Import Directory yielded zero descriptors\n")
        sys.exit(2)

seen = set()
for lib in libs:
    k = "LIB:" + lib
    if k not in seen:
        seen.add(k)
        print(k)
for sym in syms:
    k = "SYM:" + sym
    if k not in seen:
        seen.add(k)
        print(k)
PY
}

extract_pe_all() {
    local path="$1"
    local raw=""
    local parsed=""
    if command -v llvm-readobj >/dev/null 2>&1; then
        raw="$(llvm-readobj --coff-imports "$path" 2>&1)" || return 2
        parsed="$(printf '%s\n' "$raw" | parse_llvm_readobj_pe)" || return 2
        printf '%s' "$parsed"
        return 0
    elif command -v python3 >/dev/null 2>&1; then
        parsed="$(extract_pe_python "$path")" || return 2
        printf '%s' "$parsed"
        return 0
    elif command -v objdump >/dev/null 2>&1; then
        raw="$(objdump -p "$path" 2>&1)" || return 2
        parsed="$(printf '%s\n' "$raw" | parse_objdump_pe)" || return 2
        printf '%s' "$parsed"
        return 0
    elif command -v llvm-objdump >/dev/null 2>&1; then
        raw="$(llvm-objdump -p "$path" 2>&1)" || return 2
        parsed="$(printf '%s\n' "$raw" | parse_objdump_pe)" || return 2
        printf '%s' "$parsed"
        return 0
    else
        echo "ERROR: no PE inspection tool available (need llvm-readobj, python3, objdump, or llvm-objdump): $path" >&2
        return 2
    fi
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
        pe-readobj)
            parse_llvm_readobj_pe
            ;;
        pe-objdump)
            parse_objdump_pe
            ;;
        *)
            return 2
            ;;
    esac
}

audit_one() {
    local path="$1"
    if [ ! -f "$path" ] || [ ! -r "$path" ] || [ ! -s "$path" ]; then
        echo "FAIL: unreadable, missing, or empty file: $path" >&2
        return 1
    fi

    local fmt
    fmt="$(detect_format "$path")" || return 2
    if [ "$fmt" = "unknown" ]; then
        echo "FAIL: unrecognized binary format (expected Mach-O, ELF, or PE): $path" >&2
        return 1
    fi

    local deps=""
    local syms=""
    case "$fmt" in
        macho)
            deps="$(extract_macho_deps "$path")" || return 2
            syms="$(extract_macho_syms "$path")" || return 2
            ;;
        elf)
            deps="$(extract_elf_deps "$path")" || return 2
            syms="$(extract_elf_syms "$path")" || return 2
            ;;
        pe)
            local pe_tagged=""
            pe_tagged="$(extract_pe_all "$path")" || return 2
            deps="$(printf '%s\n' "$pe_tagged" | sed -nE 's/^LIB://p')" || return 2
            syms="$(printf '%s\n' "$pe_tagged" | sed -nE 's/^SYM://p')" || return 2
            ;;
        *)
            echo "FAIL: unsupported format '$fmt' for $path" >&2
            return 1
            ;;
    esac

    local dep_count=0
    if [ -n "$deps" ]; then
        dep_count="$(printf '%s\n' "$deps" | wc -l | tr -d ' ')" || return 2
    fi
    local sym_count=0
    if [ -n "$syms" ]; then
        sym_count="$(printf '%s\n' "$syms" | wc -l | tr -d ' ')" || return 2
    fi

    local lib_hits=""
    local sym_hits=""
    lib_hits="$(match_regex_fail_closed "$FORBIDDEN_LIB_REGEX" "$deps")" || return 2
    sym_hits="$(match_regex_fail_closed "$FORBIDDEN_SYM_REGEX" "$syms")" || return 2

    local combined_hits=""
    if [ -n "$lib_hits" ]; then
        local prefixed_libs=""
        prefixed_libs="$(printf '%s\n' "$lib_hits" | sed 's/^/lib:/')" || return 2
        combined_hits+="${prefixed_libs}"$'\n'
    fi
    if [ -n "$sym_hits" ]; then
        local prefixed_syms=""
        prefixed_syms="$(printf '%s\n' "$sym_hits" | sed 's/^/sym:/')" || return 2
        combined_hits+="${prefixed_syms}"$'\n'
    fi
    if [ -n "$combined_hits" ]; then
        combined_hits="$(printf '%s' "$combined_hits" | awk 'NF && !seen[$0]++')" || return 2
    fi

    if [ -n "$combined_hits" ]; then
        local joined_hits=""
        joined_hits="$(printf '%s' "$combined_hits" | tr '\n' ',' | sed 's/,$//')" || return 2
        if [ "$JSON_OUTPUT" -eq 0 ]; then
            echo "FAIL [$fmt] $path: forbidden browser/webview libraries or symbols detected:" >&2
            printf '%s\n' "$combined_hits" | sed 's/^/  - /' >&2
        fi
        printf '%s\t%s\t%s\t%s\t%s\n' "FAIL" "$fmt" "$dep_count" "$sym_count" "$joined_hits"
        return 1
    fi

    if [ "$JSON_OUTPUT" -eq 0 ]; then
        echo "PASS [$fmt] $path ($dep_count dynamic imports, $sym_count symbols inspected; 0 forbidden)"
    fi
    printf '%s\t%s\t%s\t%s\t%s\n' "PASS" "$fmt" "$dep_count" "$sym_count" ""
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

    # 1. Mock Mach-O clean pass + forbidden lib & symbol catches
    local macho_clean
    macho_clean="$(printf '/app/Demo:\n\t/System/Library/Frameworks/Metal.framework/Versions/A/Metal (compatibility version 1.0.0)\n\t/System/Library/Frameworks/AppKit.framework/Versions/C/AppKit (compatibility version 45.0.0)\n\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0)\n' | parse_mock_output macho)"
    if [ -n "$(match_regex_fail_closed "$FORBIDDEN_LIB_REGEX" "$macho_clean")" ]; then
        echo "SELF-TEST FAILED: clean Mach-O fixture triggered false positive" >&2
        return 1
    fi
    for bad in \
        "/System/Library/Frameworks/WebKit.framework/Versions/A/WebKit" \
        "@rpath/WKWebViewBridge.framework/WKWebViewBridge" \
        "@rpath/Electron Framework.framework/Electron Framework" \
        "@rpath/Chromium Embedded Framework.framework/Chromium Embedded Framework"; do
        local parsed hits
        parsed="$(printf '/app/Bad:\n\t%s (compatibility version 1.0.0)\n' "$bad" | parse_mock_output macho)"
        hits="$(match_regex_fail_closed "$FORBIDDEN_LIB_REGEX" "$parsed")"
        if [ -z "$hits" ]; then
            echo "SELF-TEST FAILED: Mach-O fixture missed forbidden dep: $bad" >&2
            return 1
        fi
    done
    if [ -z "$(match_regex_fail_closed "$FORBIDDEN_SYM_REGEX" "_OBJC_CLASS_\$_WKWebView")" ]; then
        echo "SELF-TEST FAILED: Mach-O forbidden symbol WKWebView was missed" >&2
        return 1
    fi

    # 2. Mock ELF forbidden catches (libwebkit2gtk, libwebkitgtk, libcef, QtWebEngine)
    for bad in \
        "libwebkit2gtk-4.1.so.0" \
        "libwebkitgtk-6.0.so.4" \
        "libcef.so" \
        "libQt6WebEngineCore.so.6" \
        "libjavascriptcoregtk-4.1.so.0"; do
        local parsed hits
        parsed="$(printf ' 0x0000000000000001 (NEEDED)             Shared library: [%s]\n' "$bad" | parse_mock_output elf)"
        hits="$(match_regex_fail_closed "$FORBIDDEN_LIB_REGEX" "$parsed")"
        if [ -z "$hits" ]; then
            echo "SELF-TEST FAILED: ELF fixture missed forbidden dep: $bad" >&2
            return 1
        fi
    done

    # 3. Mock PE llvm-readobj normal + DelayImport + forbidden symbol catches
    local pe_readobj_clean
    pe_readobj_clean="$(printf 'Import {\n  Name: d3d12.dll\n  Symbol: D3D12CreateDevice (0)\n}\n' | parse_mock_output pe-readobj)"
    local pe_clean_libs pe_clean_syms
    pe_clean_libs="$(printf '%s\n' "$pe_readobj_clean" | sed -nE 's/^LIB://p')"
    pe_clean_syms="$(printf '%s\n' "$pe_readobj_clean" | sed -nE 's/^SYM://p')"
    if [ -n "$(match_regex_fail_closed "$FORBIDDEN_LIB_REGEX" "$pe_clean_libs")" ] || [ -n "$(match_regex_fail_closed "$FORBIDDEN_SYM_REGEX" "$pe_clean_syms")" ]; then
        echo "SELF-TEST FAILED: clean PE llvm-readobj fixture triggered false positive" >&2
        return 1
    fi
    local pe_delay_fixture
    pe_delay_fixture="$(printf 'DelayImport {\n  Name: WebView2Loader.dll\n  Symbol: CreateCoreWebView2EnvironmentWithOptions (0)\n}\n' | parse_mock_output pe-readobj)"
    if [ -z "$(match_regex_fail_closed "$FORBIDDEN_LIB_REGEX" "$(printf '%s\n' "$pe_delay_fixture" | sed -nE 's/^LIB://p')")" ]; then
        echo "SELF-TEST FAILED: PE DelayImport fixture missed WebView2Loader.dll" >&2
        return 1
    fi
    if [ -z "$(match_regex_fail_closed "$FORBIDDEN_SYM_REGEX" "$(printf '%s\n' "$pe_delay_fixture" | sed -nE 's/^SYM://p')")" ]; then
        echo "SELF-TEST FAILED: PE DelayImport fixture missed CreateCoreWebView2EnvironmentWithOptions" >&2
        return 1
    fi

    # 4. Regression tests for llvm-objdump -p / objdump -p PE parsing:
    #    (a) Non-empty Delay Import Directory WITHOUT enumerated DLLs MUST fail closed!
    if printf 'Entry d 0000000000002000 00000040 Delay Import Directory\n' | parse_mock_output pe-objdump >/dev/null 2>&1; then
        echo "SELF-TEST FAILED: unenumerated non-empty PE Delay Import Directory did not fail closed" >&2
        return 1
    fi
    #    (b) LLVM 18/19 llvm-objdump -p 2-column symbol table importing CreateCoreWebView2EnvironmentWithOptions from Neutral.dll!
    local llvm_objdump_pe_fixture
    llvm_objdump_pe_fixture="$(cat <<'EOF' | parse_mock_output pe-objdump
The Import Tables:
  lookup 00002028 time 00000000 fwd 00000000 name 00002080 addr 00002028

    DLL Name: Neutral.dll
    Hint/Ord  Name
           0  CreateCoreWebView2EnvironmentWithOptions
           1  NeutralHelperInit
EOF
)"
    local llvm_pe_syms
    llvm_pe_syms="$(printf '%s\n' "$llvm_objdump_pe_fixture" | sed -nE 's/^SYM://p')"
    if [ -z "$(match_regex_fail_closed "$FORBIDDEN_SYM_REGEX" "$llvm_pe_syms")" ]; then
        echo "SELF-TEST FAILED: LLVM llvm-objdump -p 2-column fixture missed CreateCoreWebView2EnvironmentWithOptions" >&2
        return 1
    fi
    #    (c) Non-empty Import Directory with 0 parsed symbols/ordinals MUST fail closed!
    if printf 'The Import Tables:\n    DLL Name: Neutral.dll\n    Hint/Ord  Name\n' | parse_mock_output pe-objdump >/dev/null 2>&1; then
        echo "SELF-TEST FAILED: PE Import Directory with zero parsed symbols did not fail closed" >&2
        return 1
    fi
    echo "  [ok] PE delay-import + LLVM 18/19 2-column symbol fixture + fail-closed empty-symbol guard verified"

    # 5. Real synthetic PE32+ binary regression tests:
    #    - delay-loaded WebView2Loader.dll
    #    - neutral DLL (Neutral.dll) importing CreateCoreWebView2EnvironmentWithOptions
    #    - clean d3d12.dll
    if command -v python3 >/dev/null 2>&1; then
        python3 - "$tmpdir/delay_webview2.exe" "$tmpdir/clean_d3d12.exe" "$tmpdir/neutral_sym_webview2.exe" <<'PY'
import struct, sys

def build_pe64(path, normal_dll=None, normal_sym=None, delay_dll=None, delay_sym=None):
    # Minimal valid PE32+ file with 1 section (.rdata at RVA 0x1000, file offset 0x200)
    rdata = bytearray(0x400)
    rva_base = 0x1000

    imp_rva, imp_size = 0, 0
    dimp_rva, dimp_size = 0, 0

    if normal_dll:
        # Import descriptor at +0x00 (40 bytes including null terminator)
        # Thunk table at +0x40 (16 bytes), Hint/Name at +0x60, DLL name at +0xA0
        struct.pack_into("<IIIII", rdata, 0x00, rva_base + 0x40, 0, 0, rva_base + 0xA0, rva_base + 0x40)
        struct.pack_into("<Q", rdata, 0x40, rva_base + 0x60)
        struct.pack_into("<H", rdata, 0x60, 0)
        rdata[0x62:0x62 + len(normal_sym)] = normal_sym.encode("ascii")
        rdata[0xA0:0xA0 + len(normal_dll)] = normal_dll.encode("ascii")
        imp_rva, imp_size = rva_base + 0x00, 40

    if delay_dll:
        # Delay descriptor at +0x100 (64 bytes including null terminator), attrs=1 (RVA-based)
        # INT at +0x140, Hint/Name at +0x160, DLL name at +0x1C0
        struct.pack_into("<IIIIIIII", rdata, 0x100, 1, rva_base + 0x1C0, 0, 0, rva_base + 0x140, 0, 0, 0)
        struct.pack_into("<Q", rdata, 0x140, rva_base + 0x160)
        struct.pack_into("<H", rdata, 0x160, 0)
        rdata[0x162:0x162 + len(delay_sym)] = delay_sym.encode("ascii")
        rdata[0x1C0:0x1C0 + len(delay_dll)] = delay_dll.encode("ascii")
        dimp_rva, dimp_size = rva_base + 0x100, 64

    hdr = bytearray(0x200)
    hdr[0:2] = b"MZ"
    pe_off = 0x80
    struct.pack_into("<I", hdr, 0x3C, pe_off)
    hdr[pe_off:pe_off + 4] = b"PE\x00\x00"
    opt_size = 240
    struct.pack_into("<HHIIIHH", hdr, pe_off + 4, 0x8664, 1, 0, 0, 0, opt_size, 0x22)
    opt = pe_off + 24
    struct.pack_into("<H", hdr, opt, 0x20B)  # PE32+
    struct.pack_into("<Q", hdr, opt + 24, 0x140000000)
    struct.pack_into("<I", hdr, opt + 108, 16)  # NumberOfRvaAndSizes
    dd = opt + 112
    struct.pack_into("<II", hdr, dd + 1 * 8, imp_rva, imp_size)
    struct.pack_into("<II", hdr, dd + 13 * 8, dimp_rva, dimp_size)
    sec = opt + opt_size
    hdr[sec:sec + 6] = b".rdata"
    struct.pack_into("<IIII", hdr, sec + 8, len(rdata), rva_base, len(rdata), 0x200)

    with open(path, "wb") as f:
        f.write(hdr)
        f.write(rdata)

build_pe64(sys.argv[1], delay_dll="WebView2Loader.dll", delay_sym="CreateCoreWebView2EnvironmentWithOptions")
build_pe64(sys.argv[2], normal_dll="d3d12.dll", normal_sym="D3D12CreateDevice")
build_pe64(sys.argv[3], normal_dll="Neutral.dll", normal_sym="CreateCoreWebView2EnvironmentWithOptions")
PY
        if ! audit_one "$tmpdir/clean_d3d12.exe" >/dev/null; then
            echo "SELF-TEST FAILED: clean synthetic PE32+ binary (d3d12.dll) was rejected" >&2
            return 1
        fi
        if audit_one "$tmpdir/delay_webview2.exe" >/dev/null 2>&1; then
            echo "SELF-TEST FAILED: synthetic PE32+ binary delay-loading WebView2Loader.dll was NOT rejected" >&2
            return 1
        fi
        if audit_one "$tmpdir/neutral_sym_webview2.exe" >/dev/null 2>&1; then
            echo "SELF-TEST FAILED: synthetic PE32+ binary importing CreateCoreWebView2EnvironmentWithOptions from Neutral.dll was NOT rejected" >&2
            return 1
        fi

        # If llvm-objdump is installed, verify standalone llvm-objdump fallback (without llvm-readobj/python3/objdump)
        # catches CreateCoreWebView2EnvironmentWithOptions from Neutral.dll and fails closed on delay_webview2.exe!
        if command -v llvm-objdump >/dev/null 2>&1; then
            local only_llvm_bin="$tmpdir/only-llvm-objdump"
            mkdir -p "$only_llvm_bin"
            local t p
            for t in bash env grep awk sed od tr wc basename dirname uname llvm-objdump; do
                p="$(command -v "$t" 2>/dev/null || true)"
                [ -n "$p" ] && ln -sf "$p" "$only_llvm_bin/$t"
            done
            if ! PATH="$only_llvm_bin" bash "$0" "$tmpdir/clean_d3d12.exe" >/dev/null 2>&1; then
                echo "SELF-TEST FAILED: standalone llvm-objdump rejected clean_d3d12.exe" >&2
                return 1
            fi
            if PATH="$only_llvm_bin" bash "$0" "$tmpdir/neutral_sym_webview2.exe" >/dev/null 2>&1; then
                echo "SELF-TEST FAILED: standalone llvm-objdump missed CreateCoreWebView2EnvironmentWithOptions from Neutral.dll" >&2
                return 1
            fi
            if PATH="$only_llvm_bin" bash "$0" "$tmpdir/delay_webview2.exe" >/dev/null 2>&1; then
                echo "SELF-TEST FAILED: standalone llvm-objdump failed to reject delay_webview2.exe" >&2
                return 1
            fi
            echo "  [ok] Standalone llvm-objdump fallback: clean passed; Neutral.dll symbol + delay-load PE rejected"
        fi
        echo "  [ok] Real synthetic PE32+ check: clean d3d12.dll passed; delay-loaded WebView2Loader.dll and Neutral.dll symbol rejected"
    fi

    # 6. Real host binary pass check (/bin/true or /usr/bin/true)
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

    # 7. Real compiled ELF checks:
    #    (a) clean ELF passes
    #    (b) ELF linked to libwebkit2gtk-4.1.so.0 fails
    #    (c) ELF linked to neutrally-named libneutral_bridge.so.0 importing forbidden symbol webkit_web_view_new fails
    #    (d) Missing 'grep' from PATH fails closed (even on clean or dirty binary!)
    if [ "$(uname -s)" = "Linux" ] && command -v gcc >/dev/null 2>&1; then
        cat > "$tmpdir/dummy_webkit.c" <<'EOF'
int dummy_webkit_sym(void) { return 42; }
EOF
        cat > "$tmpdir/neutral_bridge.c" <<'EOF'
int webkit_web_view_new(void) { return 7; }
EOF
        cat > "$tmpdir/app_clean.c" <<'EOF'
int main(void) { return 0; }
EOF
        cat > "$tmpdir/app_webkit.c" <<'EOF'
extern int dummy_webkit_sym(void);
int main(void) { return dummy_webkit_sym() == 42 ? 0 : 1; }
EOF
        cat > "$tmpdir/app_sym_only.c" <<'EOF'
extern int webkit_web_view_new(void);
int main(void) { return webkit_web_view_new() == 7 ? 0 : 1; }
EOF
        gcc -shared -fPIC -Wl,-soname,libwebkit2gtk-4.1.so.0 "$tmpdir/dummy_webkit.c" -o "$tmpdir/libwebkit2gtk-4.1.so.0"
        gcc -shared -fPIC -Wl,-soname,libneutral_bridge.so.0 "$tmpdir/neutral_bridge.c" -o "$tmpdir/libneutral_bridge.so.0"
        gcc "$tmpdir/app_clean.c" -o "$tmpdir/app_clean"
        gcc "$tmpdir/app_webkit.c" -L"$tmpdir" -Wl,--no-as-needed -l:libwebkit2gtk-4.1.so.0 -Wl,-rpath,"$tmpdir" -o "$tmpdir/app_webkit"
        gcc "$tmpdir/app_sym_only.c" -L"$tmpdir" -Wl,--no-as-needed -l:libneutral_bridge.so.0 -Wl,-rpath,"$tmpdir" -o "$tmpdir/app_sym_only"

        if ! audit_one "$tmpdir/app_clean" >/dev/null; then
            echo "SELF-TEST FAILED: compiled clean ELF binary was rejected" >&2
            return 1
        fi
        if audit_one "$tmpdir/app_webkit" >/dev/null 2>&1; then
            echo "SELF-TEST FAILED: compiled ELF binary linked to libwebkit2gtk-4.1.so.0 was NOT rejected" >&2
            return 1
        fi
        if audit_one "$tmpdir/app_sym_only" >/dev/null 2>&1; then
            echo "SELF-TEST FAILED: compiled ELF binary importing forbidden symbol webkit_web_view_new was NOT rejected" >&2
            return 1
        fi

        # Regression test for missing grep on PATH: must fail closed on webkit-linked binary!
        local no_grep_bin="$tmpdir/no-grep-bin"
        mkdir -p "$no_grep_bin"
        local t p
        for t in bash env awk sed od tr wc readelf nm objdump ldd basename dirname uname; do
            p="$(command -v "$t" 2>/dev/null || true)"
            [ -n "$p" ] && ln -sf "$p" "$no_grep_bin/$t"
        done
        if PATH="$no_grep_bin" bash "$0" "$tmpdir/app_webkit" >/dev/null 2>&1; then
            echo "SELF-TEST FAILED: removing grep from PATH allowed WebKit-linked binary to pass!" >&2
            return 1
        fi

        # Regression test for failing parser/formatter (sed returning exit code 2): MUST fail closed on ELF and PE!
        local bad_sed_bin="$tmpdir/bad-sed-bin"
        mkdir -p "$bad_sed_bin"
        for t in bash env grep awk od tr wc readelf nm objdump llvm-readobj llvm-objdump ldd python3 basename dirname uname; do
            p="$(command -v "$t" 2>/dev/null || true)"
            [ -n "$p" ] && ln -sf "$p" "$bad_sed_bin/$t"
        done
        cat > "$bad_sed_bin/sed" <<'EOF'
#!/bin/sh
exit 2
EOF
        chmod +x "$bad_sed_bin/sed"
        if PATH="$bad_sed_bin" bash "$0" --json "$tmpdir/app_webkit" >/dev/null 2>&1; then
            echo "SELF-TEST FAILED: failing sed (exit 2) allowed WebKit-linked ELF to pass!" >&2
            return 1
        fi
        if PATH="$bad_sed_bin" bash "$0" --json "$tmpdir/app_sym_only" >/dev/null 2>&1; then
            echo "SELF-TEST FAILED: failing sed (exit 2) allowed forbidden-symbol ELF to pass!" >&2
            return 1
        fi
        if [ -f "$tmpdir/neutral_sym_webview2.exe" ] && PATH="$bad_sed_bin" bash "$0" --json "$tmpdir/neutral_sym_webview2.exe" >/dev/null 2>&1; then
            echo "SELF-TEST FAILED: failing sed (exit 2) allowed forbidden-symbol PE to pass!" >&2
            return 1
        fi
        echo "  [ok] Real compiled ELF checks: clean passed; libwebkit2gtk + webkit_web_view_new rejected; missing grep & failing sed (exit 2) failed closed"
    fi

    # 8. Fail-closed checks: missing file and unknown/non-binary text file
    printf 'not a binary\n' > "$tmpdir/plain.txt"
    if audit_one "$tmpdir/plain.txt" >/dev/null 2>&1; then
        echo "SELF-TEST FAILED: plain text file was not rejected" >&2
        return 1
    fi
    if audit_one "$tmpdir/does-not-exist" >/dev/null 2>&1; then
        echo "SELF-TEST FAILED: missing file was not rejected" >&2
        return 1
    fi

    echo "SELF-TEST PASSED: all Mach-O, ELF, PE (including delay-imports & symbols), missing-tool, and fail-closed checks succeeded."
}

require_core_tools || exit 2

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
    audit_rc=0
    res="$(audit_one "$target")" || audit_rc=$?
    if [ "$audit_rc" -eq 0 ]; then
        IFS=$'\t' read -r st fmt cnt symcnt hits <<<"$res"
        json_items+=("{\"file\":\"$(json_escape "$(basename "$target")")\",\"format\":\"$(json_escape "$fmt")\",\"status\":\"PASS\",\"imports_inspected\":${cnt},\"symbols_inspected\":${symcnt},\"forbidden\":[]}")
    else
        overall_status=1
        if [ "$audit_rc" -eq 1 ] && [ -n "$res" ]; then
            IFS=$'\t' read -r st fmt cnt symcnt hits <<<"$res"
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
            json_items+=("{\"file\":\"$(json_escape "$(basename "$target")")\",\"format\":\"$(json_escape "$fmt")\",\"status\":\"FAIL\",\"imports_inspected\":${cnt},\"symbols_inspected\":${symcnt},\"forbidden\":${forbidden_json}}")
        else
            json_items+=("{\"file\":\"$(json_escape "$(basename "$target")")\",\"format\":\"unknown\",\"status\":\"FAIL\",\"imports_inspected\":0,\"symbols_inspected\":0,\"forbidden\":[\"audit_error\"]}")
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
