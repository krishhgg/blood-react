#ifndef BREACT_JS_CHECK_H
#define BREACT_JS_CHECK_H

#include <stddef.h>
#include <stdint.h>

/* What a script asks for. src/main.blood has the same numbers. */
enum { CHECK_RUN = 1, CHECK_LATER = 2, CHECK_DONE = 3 };

/* The address of what adds the functions to a runtime. */
uint64_t js_check_setup(void);
/* Takes the locale of the user, as a window system does. Returns its decimal point. */
uint32_t js_check_use_locale(void);
/* Returns what the script asks for, or 0 after `most_seconds`. */
int32_t js_check_wait(uint32_t most_seconds);
/* The script does not ask for more until it has an answer, so these need no lock. */
uint64_t js_check_len(void);
void js_check_take(uint8_t *out, size_t len);
void js_check_answer(const uint8_t *text, size_t len);

#endif
