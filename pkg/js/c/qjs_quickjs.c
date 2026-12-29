/* Forwarding translation unit so Blood package.blood keeps c_sources inside pkg/js
 * while compiling the unmodified vendored QuickJS-ng v0.19.0 source in third_party/quickjs-ng. */
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>

#include "../../../third_party/quickjs-ng/dtoa.h"

/* JSON.parse uses strtod, which reads the decimal separator of the process's locale: 1.5 became 1 under a
 * German one. This is the parser that QuickJS uses for all other numbers. */
static double parse_json_number(const char *text) {
    JSATODTempMem memory;
    return js_atod(text, NULL, 10, 0, &memory);
}

#define strtod(text, end) parse_json_number(text)
#include "../../../third_party/quickjs-ng/quickjs.c"
