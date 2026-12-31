// Systems for which there is no renderer and no input yet: `open` answers 0, and then nothing else is called.
#include <stdint.h>

uint64_t breact_host_renderer_open(uint64_t host) { (void)host; return 0; }
void breact_host_renderer_close(uint64_t renderer, uint64_t host) { (void)renderer; (void)host; }
void breact_host_renderer_add_glyphs(uint64_t renderer, uint32_t which, uint32_t version, uint32_t size,
                                     const void *pixels, uint64_t length, const void *parts, uint64_t count) {
    (void)renderer; (void)which; (void)version; (void)size; (void)pixels; (void)length; (void)parts; (void)count;
}
void breact_host_renderer_set_frame(uint64_t renderer, uint32_t background, const void *quads, uint64_t quad_count,
                                    const void *sprites, uint64_t sprite_count, const void *clips, uint64_t clip_count,
                                    const void *steps, uint64_t step_count) {
    (void)renderer; (void)background; (void)quads; (void)quad_count; (void)sprites; (void)sprite_count;
    (void)clips; (void)clip_count; (void)steps; (void)step_count;
}
void breact_host_renderer_state(uint64_t renderer, uint64_t *out, uint64_t length) { (void)renderer; (void)out; (void)length; }

void breact_host_renderer_restart(uint64_t renderer) { (void)renderer; }
void breact_host_drive_fail(uint64_t renderer, uint32_t error) { (void)renderer; (void)error; }
uint64_t breact_host_drive_waiting(uint64_t renderer) { (void)renderer; return 0; }

void breact_host_view_prepare(void) {}
uint64_t breact_host_view_open(uint64_t host) { (void)host; return 0; }
void breact_host_view_close(uint64_t view) { (void)view; }
void breact_host_view_focus(uint64_t view) { (void)view; }
uint32_t breact_host_view_next(uint64_t view, int32_t *out, uint64_t length) { (void)view; (void)out; (void)length; return 0; }
void breact_host_view_text(uint64_t view, uint32_t which, uint8_t *out, uint64_t length) { (void)view; (void)which; (void)out; (void)length; }
uint32_t breact_host_view_scale(uint64_t view) { (void)view; return 1000; }
void breact_host_view_set_text(uint64_t view, uint32_t takes_text, uint32_t from, uint32_t to, int32_t x, int32_t y, int32_t height) {
    (void)view; (void)takes_text; (void)from; (void)to; (void)x; (void)y; (void)height;
}
void breact_host_view_end_preedit(uint64_t view) { (void)view; }
void breact_host_view_set_cursor(uint64_t view, uint32_t css) { (void)view; (void)css; }
uint32_t breact_host_view_set_frames(uint64_t view, uint32_t is_on) { (void)view; (void)is_on; return 0; }
uint32_t breact_host_view_copy(uint64_t view, const uint8_t *text, uint64_t length) { (void)view; (void)text; (void)length; return 0; }
uint32_t breact_host_selection_color(uint32_t is_active) { return is_active ? 0xB3D7FFFF : 0xDCDCDCFF; }

uint32_t breact_host_view_is_covered(uint64_t view) { (void)view; return 0; }
uint32_t breact_host_view_frames(uint64_t view) { (void)view; return 0; }
void breact_host_drive_clipboard(uint64_t view) { (void)view; }
void breact_host_drive_copy_elsewhere(uint64_t view, const uint8_t *text, uint64_t length) { (void)view; (void)text; (void)length; }
void breact_host_drive_no_link(uint64_t view) { (void)view; }
void breact_host_drive_button(uint64_t view, uint32_t kind, uint32_t button, int32_t x, int32_t y) {
    (void)view; (void)kind; (void)button; (void)x; (void)y;
}
void breact_host_drive_mouse(uint64_t view, uint32_t kind, int32_t x, int32_t y, uint32_t clicks, uint64_t flags) {
    (void)view; (void)kind; (void)x; (void)y; (void)clicks; (void)flags;
}
void breact_host_drive_wheel(uint64_t view, int32_t x, int32_t y, int32_t dx, int32_t dy, uint32_t phase, uint32_t momentum) {
    (void)view; (void)x; (void)y; (void)dx; (void)dy; (void)phase; (void)momentum;
}
void breact_host_drive_key(uint64_t view, uint32_t kind, uint32_t code, uint64_t flags, const uint8_t *text, uint64_t length, uint32_t is_repeat) {
    (void)view; (void)kind; (void)code; (void)flags; (void)text; (void)length; (void)is_repeat;
}
void breact_host_drive_preedit(uint64_t view, const uint8_t *text, uint64_t length, uint32_t from, uint32_t to) {
    (void)view; (void)text; (void)length; (void)from; (void)to;
}
void breact_host_drive_unmark(uint64_t view) { (void)view; }
uint32_t breact_host_drive_press(uint64_t view, uint32_t kind, uint32_t code, uint64_t flags, uint32_t is_repeat) {
    (void)view; (void)kind; (void)code; (void)flags; (void)is_repeat; return 0;
}
uint32_t breact_host_drive_is_us(uint64_t view) { (void)view; return 0; }
void breact_host_drive_insert(uint64_t view, const uint8_t *text, uint64_t length, int32_t from, int32_t to) {
    (void)view; (void)text; (void)length; (void)from; (void)to;
}
void breact_host_drive_insert_later(uint64_t view, const uint8_t *text, uint64_t length, uint32_t milliseconds) {
    (void)view; (void)text; (void)length; (void)milliseconds;
}
void breact_host_drive_text_state(uint64_t view, int32_t *out, uint64_t length) { (void)view; (void)out; (void)length; }
void breact_host_drive_cover(uint64_t view, uint32_t is_covered) { (void)view; (void)is_covered; }
void breact_host_drive_close(uint64_t view) { (void)view; }
void breact_host_drive_resize(uint64_t view, uint32_t width, uint32_t height, uint32_t width2, uint32_t height2) {
    (void)view; (void)width; (void)height; (void)width2; (void)height2;
}
void breact_host_drive_scale(uint64_t view, uint32_t scale) { (void)view; (void)scale; }
uint32_t breact_host_drive_is_key(uint64_t view) { (void)view; return 0; }
uint32_t breact_host_drive_shader_sets(void) { return 0; }
uint32_t breact_host_drive_live_views(void) { return 0; }
uint32_t breact_host_drive_live_renderers(void) { return 0; }
uint32_t breact_host_drive_live_windows(void) { return 0; }
void breact_host_drive_keep(uint64_t object, uint32_t is_kept) { (void)object; (void)is_kept; }
uint32_t breact_host_drive_is_virtual_gpu(void) { return 0; }
uint64_t breact_host_drive_memory(uint32_t is_gpu) { (void)is_gpu; return 0; }
