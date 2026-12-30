/* Systems without CoreText: there is no store, no font and no glyph. A program needs a window before it needs fonts,
 * and says there that this system has none. */
#include "breact_coretext.h"

uint64_t breact_coretext_open(void) { return 0; }
void breact_coretext_close(uint64_t store) { (void)store; }
uint32_t breact_coretext_font(uint64_t store, const uint8_t *families, size_t len, int32_t size, uint32_t weight,
                              int32_t letter_spacing) {
    (void)store; (void)families; (void)len; (void)size; (void)weight; (void)letter_spacing; return 0;
}
uint32_t breact_coretext_first_face(uint64_t store, uint32_t font) { (void)store; (void)font; return 0; }
void breact_coretext_metrics(uint64_t store, uint32_t face, uint32_t scale, int32_t *out, size_t len) {
    (void)store; (void)face; (void)scale;
    for (size_t i = 0; i < len; i++) out[i] = 0;
}
/* One number: there are no clusters. */
uint64_t breact_coretext_shape(uint64_t store, uint32_t font, uint32_t scale, const uint8_t *text, size_t len, int32_t is_right_to_left,
                               int32_t has_letter_spacing) {
    (void)store; (void)font; (void)scale; (void)text; (void)len; (void)is_right_to_left; (void)has_letter_spacing; return 1;
}
void breact_coretext_take(uint64_t store, int32_t *out, size_t len) {
    (void)store;
    for (size_t i = 0; i < len; i++) out[i] = 0;
}
uint64_t breact_coretext_mask(uint64_t store, uint32_t face, uint32_t id, uint32_t scale, uint32_t place, uint32_t shade,
                              int32_t *out, size_t len) {
    (void)store; (void)face; (void)id; (void)scale; (void)place; (void)shade;
    for (size_t i = 0; i < len; i++) out[i] = 0;
    return 0;
}
void breact_coretext_take_pixels(uint64_t store, uint8_t *out, size_t len) { (void)store; (void)out; (void)len; }
