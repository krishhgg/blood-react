// Systems for which there is no renderer yet: `open` answers 0, and then nothing else is called.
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
