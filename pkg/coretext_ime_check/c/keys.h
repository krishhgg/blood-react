#ifndef BREACT_CORETEXT_IME_CHECK_KEYS_H
#define BREACT_CORETEXT_IME_CHECK_KEYS_H

#include <stddef.h>
#include <stdint.h>

/* All of these act only on the newest window of this process that takes text. They return 0 if there is none. */

/* 1 if the keyboard layout is a Latin one of the US, where Option+E is a dead key. If not, it says so and names it. */
int32_t breact_coretext_ime_check_is_us(void);
/* Puts a key press into the queue of this process, as the system does for a real one. */
int32_t breact_coretext_ime_check_press(uint32_t key_code, int32_t is_option);
/* What an input method calls. A `from` below 0 is no range. */
int32_t breact_coretext_ime_check_mark(const uint8_t *text, size_t len, int32_t from, int32_t length, int32_t replaced_from, int32_t replaced_length);
int32_t breact_coretext_ime_check_commit(const uint8_t *text, size_t len, int32_t replaced_from, int32_t replaced_length);
int32_t breact_coretext_ime_check_unmark(void);
/* What an input method asks: the selected range, the marked range, and the rectangle of the text in thousandths of a
 * point from the top left of the content. */
int32_t breact_coretext_ime_check_ask(int32_t *out, size_t len);

#endif
