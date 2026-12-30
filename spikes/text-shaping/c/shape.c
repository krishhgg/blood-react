// The parts of HarfBuzz and FreeType that this experiment needs. Both are opened at run time, so no
// headers have to be installed. HarfBuzz reads advances from the font itself, without FreeType. FreeType
// only unpacks .woff2 files.
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { uint32_t codepoint, mask, cluster, var1, var2; } GlyphInfo;
typedef struct { int32_t x_advance, y_advance, x_offset, y_offset; uint32_t var; } GlyphPosition;
typedef struct { uint32_t tag, value; unsigned start, end; } Feature;
typedef struct { int32_t ascender, descender, line_gap, reserved[9]; } Extents;

static struct {
    void *(*blob_create)(const char *, unsigned, int, void *, void (*)(void *));
    void *(*blob_create_from_file)(const char *);
    unsigned (*blob_get_length)(void *);
    void *(*face_create)(void *, unsigned);
    void *(*font_create)(void *);
    void (*font_set_scale)(void *, int, int);
    int (*font_get_h_extents)(void *, Extents *);
    void *(*buffer_create)(void);
    void (*buffer_clear_contents)(void *);
    void (*buffer_add_utf8)(void *, const char *, int, unsigned, int);
    void (*buffer_guess_segment_properties)(void *);
    void (*buffer_set_direction)(void *, int);
    GlyphInfo *(*buffer_get_glyph_infos)(void *, unsigned *);
    GlyphPosition *(*buffer_get_glyph_positions)(void *, unsigned *);
    void (*shape)(void *, void *, const Feature *, unsigned);
} hb;

static void *buffer;

static int load_harfbuzz(void) {
    void *library = dlopen("libharfbuzz.so.0", RTLD_NOW);
    if (!library) return 0;
#define LOAD(name) if (!(*(void **)&hb.name = dlsym(library, "hb_" #name))) return 0
    LOAD(blob_create); LOAD(blob_create_from_file); LOAD(blob_get_length); LOAD(face_create); LOAD(font_create);
    LOAD(font_set_scale); LOAD(font_get_h_extents); LOAD(buffer_create); LOAD(buffer_clear_contents);
    LOAD(buffer_add_utf8); LOAD(buffer_guess_segment_properties); LOAD(buffer_set_direction);
    LOAD(buffer_get_glyph_infos); LOAD(buffer_get_glyph_positions); LOAD(shape);
#undef LOAD
    buffer = hb.buffer_create();
    return 1;
}

// The whole font of a .woff2 file.
static void *unpack(const char *path) {
    void *library = dlopen("libfreetype.so.6", RTLD_NOW), *instance = 0, *face = 0;
    if (!library) return 0;
    int (*init)(void **) = (int (*)(void **))dlsym(library, "FT_Init_FreeType");
    int (*open)(void *, const char *, long, void **) = (int (*)(void *, const char *, long, void **))dlsym(library, "FT_New_Face");
    int (*load)(void *, unsigned long, long, char *, unsigned long *) =
        (int (*)(void *, unsigned long, long, char *, unsigned long *))dlsym(library, "FT_Load_Sfnt_Table");
    int (*done)(void *) = (int (*)(void *))dlsym(library, "FT_Done_FreeType");
    if (!init || !open || !load || !done || init(&instance)) return 0;
    unsigned long size = 0;
    char *data = 0;
    if (!open(instance, path, 0, &face) && !load(face, 0, 0, 0, &size) && (data = malloc(size)) && load(face, 0, 0, data, &size)) {
        free(data);
        data = 0;
    }
    done(instance);
    return data ? hb.blob_create(data, (unsigned)size, 2, data, free) : 0;
}

// A font, or 0.
uint64_t breact_shape_open(const uint8_t *path, uint64_t length) {
    char name[4096];
    if (length >= sizeof name || (!buffer && !load_harfbuzz())) return 0;
    memcpy(name, path, length);
    name[length] = 0;
    int is_packed = length > 6 && !strcmp(name + length - 6, ".woff2");
    void *blob = is_packed ? unpack(name) : hb.blob_create_from_file(name);
    if (!blob || hb.blob_get_length(blob) == 0) return 0;
    return (uint64_t)(uintptr_t)hb.font_create(hb.face_create(blob, 0));
}

// Ascent, descent and gap in units of `scale` for 1 em.
void breact_shape_extents(uint64_t font, int32_t scale, int32_t *out, uint64_t length) {
    Extents extents = {0};
    hb.font_set_scale((void *)(uintptr_t)font, scale, scale);
    hb.font_get_h_extents((void *)(uintptr_t)font, &extents);
    if (length < 3) return;
    out[0] = extents.ascender;
    out[1] = -extents.descender;
    out[2] = extents.line_gap;
}

// Writes three numbers for each cluster in the order of the text: its start, its advance in units of
// `scale` for 1 em, and whether the font has all of it. Returns the clusters, or -1 if there is no room.
int64_t breact_shape_run(uint64_t font, int32_t scale, uint32_t has_kerning, uint32_t has_ligatures, uint32_t is_right_to_left, const uint8_t *text, uint64_t length, int32_t *out, uint64_t room) {
    // kern, liga, clig, calt
    static const uint32_t names[] = {0x6b65726e, 0x6c696761, 0x636c6967, 0x63616c74};
    Feature off[4];
    unsigned count_off = 0;
    for (int i = 0; i < 4; i++) {
        if (i == 0 ? !has_kerning : !has_ligatures) off[count_off++] = (Feature){names[i], 0, 0, (unsigned)-1};
    }
    hb.font_set_scale((void *)(uintptr_t)font, scale, scale);
    hb.buffer_clear_contents(buffer);
    hb.buffer_add_utf8(buffer, (const char *)text, (int)length, 0, (int)length);
    hb.buffer_set_direction(buffer, is_right_to_left ? 5 : 4);
    hb.buffer_guess_segment_properties(buffer);
    hb.shape((void *)(uintptr_t)font, buffer, off, count_off);
    unsigned count = 0;
    const GlyphInfo *infos = hb.buffer_get_glyph_infos(buffer, &count);
    const GlyphPosition *positions = hb.buffer_get_glyph_positions(buffer, &count);
    int64_t clusters = 0;
    for (unsigned i = 0; i < count; i++) {
        unsigned at = is_right_to_left ? count - 1 - i : i;
        if (clusters == 0 || out[clusters * 3 - 3] != (int32_t)infos[at].cluster) {
            if ((uint64_t)(clusters + 1) * 3 > room) return -1;
            out[clusters * 3] = (int32_t)infos[at].cluster;
            out[clusters * 3 + 1] = 0;
            out[clusters * 3 + 2] = 1;
            clusters++;
        }
        out[clusters * 3 - 2] += positions[at].x_advance;
        if (infos[at].codepoint == 0) out[clusters * 3 - 1] = 0;
    }
    return clusters;
}

// The memory of the process that no file backs, in KiB.
uint64_t breact_shape_memory(void) {
    unsigned long long size = 0;
    char line[256];
    FILE *status = fopen("/proc/self/status", "r");
    while (status && fgets(line, sizeof line, status) && sscanf(line, "RssAnon: %llu", &size) != 1) {}
    if (status) fclose(status);
    return size;
}
