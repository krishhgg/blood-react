#ifndef BREACT_CORETEXT_CHECK_LINE_H
#define BREACT_CORETEXT_CHECK_LINE_H

#include <stddef.h>
#include <stdint.h>

/* Draws a line of black text in one piece, without smoothing: B, G, R, A for each px. It starts at the left edge. */
void breact_coretext_check_line(const uint8_t *font_name, size_t name_len, double size, double scale, const uint8_t *text,
                                size_t text_len, uint32_t width, uint32_t baseline, uint8_t *pixels, size_t len);

#endif
