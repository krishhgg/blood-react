/* Fonts, shaping and drawing with CoreText. One thread at a time may use a store. All lengths are thousandths of a CSS px. */
#ifndef BREACT_CORETEXT_H
#define BREACT_CORETEXT_H

#include <stddef.h>
#include <stdint.h>

/* What was opened stays open until the store is closed. */
uint64_t breact_coretext_open(void);
void breact_coretext_close(uint64_t store);

/* The number of a font. `families` are names in UTF-8 with a 0 after each. An empty name is the system's own font. */
uint32_t breact_coretext_font(uint64_t store, const uint8_t *families, size_t len, int32_t size, uint32_t weight,
                              int32_t letter_spacing);

/* The face that a font draws with first. A face is a font as the system has it, in one size, and is never 0. An unknown
 * font has the face 0, an unknown face has no height, and there are no clusters without a font or a scale. */
uint32_t breact_coretext_first_face(uint64_t store, uint32_t font);

/* Ascent, descent and line gap, rounded to device px as in Chrome. `scale` is how many of them a CSS px has. */
void breact_coretext_metrics(uint64_t store, uint32_t face, uint32_t scale, int32_t *out, size_t len);

/* Shapes a text of one direction, in valid UTF-8, and returns how many numbers `take` gives. The first one is the count
 * of clusters. Each cluster has 3: from, advance, and the face if it is not the first one, else 0. Each glyph has 5: the
 * start of its cluster, face, id, x, y. Only emoji depend on `scale`, the device px of a CSS px. */
uint64_t breact_coretext_shape(uint64_t store, uint32_t font, uint32_t scale, const uint8_t *text, size_t len, int32_t is_right_to_left,
                               int32_t has_letter_spacing);
void breact_coretext_take(uint64_t store, int32_t *out, size_t len);

/* Draws a glyph and returns how many bytes `take_pixels` gives. `out` gets left, top, width, height, and 1 if it has
 * colors of its own. `scale` is in thousandths, `place` in quarters of a device px, and `shade` is 0 to 4: see
 * masks.blood. A glyph that is empty, unknown or larger than 2048 px has no pixels. */
uint64_t breact_coretext_mask(uint64_t store, uint32_t face, uint32_t id, uint32_t scale, uint32_t place, uint32_t shade,
                              int32_t *out, size_t len);
void breact_coretext_take_pixels(uint64_t store, uint8_t *out, size_t len);

#endif
