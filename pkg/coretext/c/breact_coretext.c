#include "breact_coretext.h"

#include <CoreText/CoreText.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

/* What the Objective-C runtime offers to C, for the objects that CoreText itself releases later. */
extern void *objc_autoreleasePoolPush(void);
extern void objc_autoreleasePoolPop(void *pool);

/* Chrome allows no larger font. */
#define MOST_SIZE 10000000
#define WEIGHT_AXIS 0x77676874 /* wght */
#define NO_GLYPH 0xFFFF
#define MOST_PIXELS 2048
#define SHADES 5

typedef struct {
    CTFontRef font;
    uint32_t face;
    int32_t size;
    int32_t letter_spacing;
} Font;

typedef struct {
    CTFontRef font;
    int32_t size;
} Face;

/* A glyph as CoreText places it. */
typedef struct {
    CFIndex at;
    uint32_t face, id;
    double x, y, advance;
} Piece;

typedef struct {
    Font *fonts;
    size_t font_count, font_room;
    Face *faces;
    size_t face_count, face_room;
    /* From a request to the number of a font, and from a CTFont and from what makes a face to the number of a face. */
    CFMutableDictionaryRef font_numbers, font_faces, face_numbers;
    int32_t *out;
    size_t out_count, out_room;
    uint8_t *pixels;
    size_t pixel_count;
    uint8_t curves[SHADES][256];
} Store;

/* Room for one more. There is no way on without memory, as in Blood. */
static void *grown(void *items, size_t count, size_t *room, size_t size) {
    if (count < *room) return items;
    *room = *room ? *room * 2 : 16;
    items = realloc(items, *room * size);
    if (!items) abort();
    return items;
}

static void *allocated(size_t count, size_t size) {
    void *items = calloc(count ? count : 1, size);
    if (!items) abort();
    return items;
}

static int32_t clamped(int64_t number) {
    return number > INT32_MAX ? INT32_MAX : number < -INT32_MAX ? -INT32_MAX : (int32_t)number;
}

/* CoreText takes a size of 0 as 12. Here it gets one that no other size has, so that it has faces of its own. */
static double points(int32_t size) { return size > 0 ? size / 1000.0 : 1.0005; }

/* ---------- The store ---------- */

static double to_srgb(double light) { return light <= 0.0031308 ? 12.92 * light : 1.055 * pow(light, 1 / 2.4) - 0.055; }

static double to_light(double srgb) { return srgb <= 0.04045 ? srgb / 12.92 : pow((srgb + 0.055) / 1.055, 2.4); }

/* What Chrome makes of the coverage that CoreText draws for smoothed text. First it undoes a gamma of 2. Then it takes
 * the coverage that looks right for a text of this lightness on its opposite. Measured, see docs/architecture/coretext.md. */
static void fill_curve(uint8_t *curve, double text) {
    double ground = 1 - text;
    for (int i = 0; i < 256; i++) {
        double rest = 1 - i / 255.0;
        double coverage = round(255 * (1 - rest * rest)) / 255;
        double mixed = to_srgb(to_light(text) * coverage + to_light(ground) * (1 - coverage));
        curve[i] = (uint8_t)lround(255 * (mixed - ground) / (text - ground));
    }
}

uint64_t breact_coretext_open(void) {
    Store *store = allocated(1, sizeof *store);
    for (int i = 0; i < 256; i++) store->curves[0][i] = (uint8_t)i;
    for (int shade = 1; shade < SHADES; shade++) fill_curve(store->curves[shade], (shade - 1) / 7.0);
    store->font_numbers = CFDictionaryCreateMutable(0, 0, &kCFTypeDictionaryKeyCallBacks, 0);
    store->font_faces = CFDictionaryCreateMutable(0, 0, &kCFTypeDictionaryKeyCallBacks, 0);
    store->face_numbers = CFDictionaryCreateMutable(0, 0, &kCFTypeDictionaryKeyCallBacks, 0);
    return (uint64_t)(uintptr_t)store;
}

void breact_coretext_close(uint64_t handle) {
    Store *store = (Store *)(uintptr_t)handle;
    for (size_t i = 0; i < store->font_count; i++) CFRelease(store->fonts[i].font);
    for (size_t i = 0; i < store->face_count; i++) CFRelease(store->faces[i].font);
    CFRelease(store->font_numbers);
    CFRelease(store->font_faces);
    CFRelease(store->face_numbers);
    free(store->fonts);
    free(store->faces);
    free(store->out);
    free(store->pixels);
    free(store);
}

/* ---------- Finding fonts ---------- */

/* What a glyph looks like depends on this. Without ligatures, CoreText takes a font that has only other features. */
static CFArrayRef face_key(CTFontRef font) {
    double size = CTFontGetSize(font);
    CFStringRef name = CTFontCopyPostScriptName(font);
    CFNumberRef size_number = CFNumberCreate(0, kCFNumberDoubleType, &size);
    CFDictionaryRef variation = CTFontCopyVariation(font);
    const void *parts[] = {name, size_number, variation};
    CFArrayRef key = CFArrayCreate(0, parts, variation ? 3 : 2, &kCFTypeArrayCallBacks);
    CFRelease(name);
    CFRelease(size_number);
    if (variation) CFRelease(variation);
    return key;
}

static uint32_t face_of(Store *store, CTFontRef font, int32_t size) {
    const void *number = 0;
    if (CFDictionaryGetValueIfPresent(store->font_faces, font, &number)) return (uint32_t)(uintptr_t)number;
    CFArrayRef key = face_key(font);
    if (!CFDictionaryGetValueIfPresent(store->face_numbers, key, &number)) {
        store->faces = grown(store->faces, store->face_count, &store->face_room, sizeof *store->faces);
        store->faces[store->face_count++] = (Face){CFRetain(font), size};
        number = (const void *)(uintptr_t)store->face_count;
        CFDictionarySetValue(store->face_numbers, key, number);
    }
    CFRelease(key);
    CFDictionarySetValue(store->font_faces, font, number);
    return (uint32_t)(uintptr_t)number;
}

/* The weight of CSS for what CoreText says from -1 to 1. */
static uint32_t css_weight(double trait) {
    static const double limits[] = {-0.7, -0.5, -0.2, 0.12, 0.27, 0.35, 0.48, 0.59};
    uint32_t weight = 100;
    for (int i = 0; i < 8 && trait > limits[i]; i++) weight += 100;
    return weight;
}

/* How far a weight is from the wanted one, by the rules of CSS Fonts 4, 5.2. */
static uint32_t weight_distance(uint32_t wanted, uint32_t weight) {
    if (weight == wanted) return 0;
    if (wanted >= 400 && wanted <= 500) {
        if (weight > wanted && weight <= 500) return weight - wanted;
        return weight < wanted ? 1000 + wanted - weight : 2000 + weight - wanted;
    }
    int is_preferred = wanted < 400 ? weight < wanted : weight > wanted;
    return (is_preferred ? 0 : 1000) + (weight > wanted ? weight - wanted : wanted - weight);
}

static double trait_of(CFDictionaryRef traits, CFStringRef name) {
    double value = 0;
    CFNumberRef number = CFDictionaryGetValue(traits, name);
    if (number) CFNumberGetValue(number, kCFNumberDoubleType, &value);
    return value;
}

/* The descriptors that have this name, or 0. */
static CFArrayRef named(CFStringRef attribute, CFStringRef name) {
    CFDictionaryRef attributes = CFDictionaryCreate(0, (const void **)&attribute, (const void **)&name, 1,
                                                    &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    CFSetRef mandatory = CFSetCreate(0, (const void **)&attribute, 1, &kCFTypeSetCallBacks);
    CTFontDescriptorRef wanted = CTFontDescriptorCreateWithAttributes(attributes);
    CFArrayRef found = CTFontDescriptorCreateMatchingFontDescriptors(wanted, mandatory);
    CFRelease(wanted);
    CFRelease(mandatory);
    CFRelease(attributes);
    if (found && CFArrayGetCount(found) > 0) return found;
    if (found) CFRelease(found);
    return 0;
}

/* The upright member of a family that is nearest to a weight. Without a family, a font with exactly this name. */
static CTFontDescriptorRef installed(CFStringRef name, uint32_t weight) {
    CFArrayRef members = named(kCTFontFamilyNameAttribute, name);
    if (!members && !(members = named(kCTFontNameAttribute, name))) return 0;
    CTFontDescriptorRef best = 0;
    double best_distance = INFINITY;
    for (CFIndex i = 0; i < CFArrayGetCount(members); i++) {
        CTFontDescriptorRef member = CFArrayGetValueAtIndex(members, i);
        CFDictionaryRef traits = CTFontDescriptorCopyAttribute(member, kCTFontTraitsAttribute);
        if (!traits) continue;
        double distance = weight_distance(weight, css_weight(trait_of(traits, kCTFontWeightTrait)));
        if ((uint32_t)trait_of(traits, kCTFontSymbolicTrait) & kCTFontTraitItalic) distance += 10000;
        distance += 100000 * fabs(trait_of(traits, kCTFontWidthTrait));
        CFRelease(traits);
        if (distance >= best_distance) continue;
        best_distance = distance;
        best = member;
    }
    if (best) CFRetain(best);
    CFRelease(members);
    return best;
}

/* The system's own font. Its axis goes to any weight. */
static CTFontDescriptorRef system_font(double size, uint32_t weight) {
    CTFontRef plain = CTFontCreateUIFontForLanguage(kCTFontUIFontSystem, size, 0);
    if (!plain) plain = CTFontCreateWithName(CFSTR("Helvetica"), size, 0);
    CTFontDescriptorRef found = CTFontCopyFontDescriptor(plain);
    CFRelease(plain);
    if (weight == 400) return found;
    int32_t axis = WEIGHT_AXIS;
    CFNumberRef key = CFNumberCreate(0, kCFNumberSInt32Type, &axis);
    CTFontDescriptorRef varied = CTFontDescriptorCreateCopyWithVariation(found, key, weight);
    CFRelease(key);
    if (!varied) return found;
    CFRelease(found);
    return varied;
}

/* A descriptor for each family that is there, or for the system's font if there is none. */
static CFMutableArrayRef descriptors_of(const uint8_t *families, size_t len, double size, uint32_t weight) {
    CFMutableArrayRef found = CFArrayCreateMutable(0, 0, &kCFTypeArrayCallBacks);
    for (size_t from = 0; from < len;) {
        size_t to = from;
        while (to < len && families[to]) to++;
        CTFontDescriptorRef each = 0;
        CFStringRef name = CFStringCreateWithBytes(0, families + from, (CFIndex)(to - from), kCFStringEncodingUTF8, 0);
        if (name) {
            each = to == from ? system_font(size, weight) : installed(name, weight);
            CFRelease(name);
        }
        if (each) {
            CFArrayAppendValue(found, each);
            CFRelease(each);
        }
        from = to + 1;
    }
    if (CFArrayGetCount(found) == 0) {
        CTFontDescriptorRef system = system_font(size, weight);
        CFArrayAppendValue(found, system);
        CFRelease(system);
    }
    return found;
}

/* The first descriptor, with the others for what it does not have. */
static CTFontRef font_with_fallbacks(CFMutableArrayRef descriptors, double size) {
    CTFontDescriptorRef first = CFRetain(CFArrayGetValueAtIndex(descriptors, 0));
    CFArrayRemoveValueAtIndex(descriptors, 0);
    CFStringRef key = kCTFontCascadeListAttribute;
    CFDictionaryRef attributes = CFDictionaryCreate(0, (const void **)&key, (const void **)&descriptors, 1,
                                                    &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    CTFontDescriptorRef all = CTFontDescriptorCreateCopyWithAttributes(first, attributes);
    CTFontRef font = CTFontCreateWithFontDescriptor(all, size, 0);
    CFRelease(all);
    CFRelease(attributes);
    CFRelease(first);
    return font;
}

uint32_t breact_coretext_font(uint64_t handle, const uint8_t *families, size_t len, int32_t size, uint32_t weight,
                              int32_t letter_spacing) {
    Store *store = (Store *)(uintptr_t)handle;
    size = size < 0 ? 0 : size > MOST_SIZE ? MOST_SIZE : size;
    weight = weight < 1 ? 1 : weight > 1000 ? 1000 : weight;
    if (size == 0) letter_spacing = 0;
    int32_t numbers[] = {size, (int32_t)weight, letter_spacing};
    CFMutableDataRef request = CFDataCreateMutable(0, 0);
    CFDataAppendBytes(request, (const uint8_t *)numbers, sizeof numbers);
    CFDataAppendBytes(request, families, (CFIndex)len);
    const void *known = 0;
    if (!CFDictionaryGetValueIfPresent(store->font_numbers, request, &known)) {
        void *pool = objc_autoreleasePoolPush();
        CFMutableArrayRef descriptors = descriptors_of(families, len, points(size), weight);
        CTFontRef font = font_with_fallbacks(descriptors, points(size));
        CFRelease(descriptors);
        store->fonts = grown(store->fonts, store->font_count, &store->font_room, sizeof *store->fonts);
        known = (const void *)(uintptr_t)store->font_count;
        store->fonts[store->font_count++] = (Font){font, face_of(store, font, size), size, letter_spacing};
        CFDictionarySetValue(store->font_numbers, request, known);
        objc_autoreleasePoolPop(pool);
    }
    CFRelease(request);
    return (uint32_t)(uintptr_t)known;
}

uint32_t breact_coretext_first_face(uint64_t handle, uint32_t font) {
    Store *store = (Store *)(uintptr_t)handle;
    return font < store->font_count ? store->fonts[font].face : 0;
}

/* Emoji are wider and higher than their size below 28 px. What counts is their size in device px, so this is the font to
 * ask for them. Others grow evenly, and for them it is 0. */
static CTFontRef emoji_in_device_px(CTFontRef font, uint32_t scale) {
    if (!(CTFontGetSymbolicTraits(font) & kCTFontTraitColorGlyphs)) return 0;
    CFStringRef name = CTFontCopyPostScriptName(font);
    int is_emoji = CFEqual(name, CFSTR("AppleColorEmoji"));
    CFRelease(name);
    return is_emoji ? CTFontCreateCopyWithAttributes(font, CTFontGetSize(font) * scale, 0, 0) : 0;
}

static int32_t whole_px(double length, uint32_t scale) { return clamped(lround(length * scale) * 1000L / scale); }

void breact_coretext_metrics(uint64_t handle, uint32_t number, uint32_t scale, int32_t *out, size_t len) {
    Store *store = (Store *)(uintptr_t)handle;
    if (len < 3) return;
    memset(out, 0, 3 * sizeof *out);
    if (number == 0 || number > store->face_count || scale == 0) return;
    Face face = store->faces[number - 1];
    if (face.size == 0) return;
    CTFontRef emoji = emoji_in_device_px(face.font, scale);
    if (emoji) {
        out[0] = whole_px(CTFontGetAscent(emoji) / scale, scale);
        out[1] = whole_px(CTFontGetDescent(emoji) / scale, scale);
        out[2] = whole_px(CTFontGetLeading(emoji) / scale, scale);
        CFRelease(emoji);
        return;
    }
    out[0] = whole_px(CTFontGetAscent(face.font), scale);
    out[1] = whole_px(CTFontGetDescent(face.font), scale);
    out[2] = whole_px(CTFontGetLeading(face.font), scale);
    /* These three are higher in browsers on the Mac, so that they are as high as their counterparts on Windows. */
    CFStringRef family = CTFontCopyFamilyName(face.font);
    if (CFEqual(family, CFSTR("Times")) || CFEqual(family, CFSTR("Helvetica")) || CFEqual(family, CFSTR("Courier"))) {
        out[0] += whole_px((out[0] + out[1]) / 1000.0 * 0.15, scale);
    }
    CFRelease(family);
}

/* ---------- Shaping ---------- */

static CTLineRef line_in(CFAttributedStringRef string, CFDictionaryRef options) {
    CTTypesetterRef typesetter = CTTypesetterCreateWithAttributedStringAndOptions(string, options);
    CTLineRef line = typesetter ? CTTypesetterCreateLine(typesetter, CFRangeMake(0, 0)) : 0;
    if (typesetter) CFRelease(typesetter);
    return line;
}

/* As a fallback of its own font, the system takes emoji for its menus, which are wider and as low as a letter. Browsers
 * take the usual ones. Returns whether there was something to change in the string. */
static int take_usual_emoji(CTLineRef line, CFMutableAttributedStringRef string) {
    int has_changed = 0;
    CFArrayRef runs = CTLineGetGlyphRuns(line);
    for (CFIndex i = 0; i < CFArrayGetCount(runs); i++) {
        CTRunRef run = CFArrayGetValueAtIndex(runs, i);
        CTFontRef used = CFDictionaryGetValue(CTRunGetAttributes(run), kCTFontAttributeName);
        if (!used || !(CTFontGetSymbolicTraits(used) & kCTFontTraitColorGlyphs)) continue;
        CFStringRef name = CTFontCopyPostScriptName(used);
        if (CFEqual(name, CFSTR(".AppleColorEmojiUI"))) {
            CTFontRef usual = CTFontCreateWithName(CFSTR("AppleColorEmoji"), CTFontGetSize(used), 0);
            CFAttributedStringSetAttribute(string, CTRunGetStringRange(run), kCTFontAttributeName, usual);
            CFRelease(usual);
            has_changed = 1;
        }
        CFRelease(name);
    }
    return has_changed;
}

static CTLineRef line_of(CFStringRef text, Font font, int is_right_to_left, int has_ligatures) {
    int32_t level = is_right_to_left ? 1 : 0, ligatures = has_ligatures ? 1 : 0;
    CFNumberRef level_number = CFNumberCreate(0, kCFNumberSInt32Type, &level);
    CFNumberRef ligatures_number = CFNumberCreate(0, kCFNumberSInt32Type, &ligatures);
    const void *names[] = {kCTFontAttributeName, kCTLigatureAttributeName};
    const void *values[] = {font.font, ligatures_number};
    CFDictionaryRef attributes = CFDictionaryCreate(0, names, values, 2, &kCFTypeDictionaryKeyCallBacks,
                                                    &kCFTypeDictionaryValueCallBacks);
    CFMutableAttributedStringRef string = CFAttributedStringCreateMutable(0, 0);
    CFAttributedStringReplaceString(string, CFRangeMake(0, 0), text);
    CFAttributedStringSetAttributes(string, CFRangeMake(0, CFStringGetLength(text)), attributes, 1);
    const void *option_names[] = {kCTTypesetterOptionForcedEmbeddingLevel, kCTTypesetterOptionAllowUnboundedLayout};
    const void *option_values[] = {level_number, kCFBooleanTrue};
    CFDictionaryRef options = CFDictionaryCreate(0, option_names, option_values, 2, &kCFTypeDictionaryKeyCallBacks,
                                                 &kCFTypeDictionaryValueCallBacks);
    CTLineRef line = line_in(string, options);
    if (line && take_usual_emoji(line, string)) {
        CFRelease(line);
        line = line_in(string, options);
    }
    CFRelease(options);
    CFRelease(string);
    CFRelease(attributes);
    CFRelease(ligatures_number);
    CFRelease(level_number);
    return line;
}

/* Browsers give each glyph of the emoji font the room of a picture, also a space or a digit. All pictures are equally
 * wide. The advance of CoreText is often 1 px more. */
static double emoji_room(CTFontRef emoji, uint32_t scale) {
    const UniChar face[] = {0xD83D, 0xDE00};
    CGGlyph ids[2] = {0};
    CTFontGetGlyphsForCharacters(emoji, face, ids, 2);
    return (double)lround(CTFontGetBoundingRectsForGlyphs(emoji, kCTFontOrientationHorizontal, ids, 0, 1).size.width) / scale;
}

/* The glyphs of a line, from the left. */
static Piece *pieces_of(Store *store, CTLineRef line, Font font, uint32_t scale, size_t *count) {
    size_t most = line ? (size_t)CTLineGetGlyphCount(line) : 0;
    Piece *pieces = allocated(most, sizeof *pieces);
    CGGlyph *ids = allocated(most, sizeof *ids);
    CFIndex *places = allocated(most, sizeof *places);
    CGPoint *points = allocated(most, sizeof *points);
    CGSize *advances = allocated(most, sizeof *advances);
    double moved = 0;
    *count = 0;
    CFArrayRef runs = line ? CTLineGetGlyphRuns(line) : 0;
    for (CFIndex i = 0; runs && i < CFArrayGetCount(runs); i++) {
        CTRunRef run = CFArrayGetValueAtIndex(runs, i);
        size_t glyphs = (size_t)CTRunGetGlyphCount(run);
        if (glyphs == 0 || glyphs > most - *count) continue;
        CTRunGetGlyphs(run, CFRangeMake(0, 0), ids);
        CTRunGetStringIndices(run, CFRangeMake(0, 0), places);
        CTRunGetPositions(run, CFRangeMake(0, 0), points);
        CTRunGetAdvances(run, CFRangeMake(0, 0), advances);
        CTFontRef used = CFDictionaryGetValue(CTRunGetAttributes(run), kCTFontAttributeName);
        uint32_t face = used ? face_of(store, used, font.size) : font.face;
        CTFontRef emoji = used ? emoji_in_device_px(used, scale) : 0;
        double room = emoji ? emoji_room(emoji, scale) : 0;
        for (size_t j = 0; j < glyphs; j++) {
            double usual = emoji ? CTFontGetAdvancesForGlyphs(used, kCTFontOrientationHorizontal, &ids[j], 0, 1) : 0;
            double more = usual > 0 ? room - usual : 0;
            pieces[(*count)++] = (Piece){places[j], face, ids[j], points[j].x + moved, points[j].y, advances[j].width + more};
            moved += more;
        }
        if (emoji) CFRelease(emoji);
    }
    free(ids);
    free(places);
    free(points);
    free(advances);
    return pieces;
}

/* Characters that show nothing and take no room, as in Chrome. The joiners are not here, because they change others. */
static int is_invisible(uint32_t c) {
    return c < 0x20 || (c >= 0x7F && c < 0xA0) || c == 0xAD || c == 0x200B || c == 0x200E || c == 0x200F || (c >= 0x202A && c <= 0x202E) ||
           c == 0xFEFF || c == 0xFFFC;
}

/* Letters of Arabic, Syriac, Mandaic, N'Ko and Mongolian touch each other, so CSS leaves no space between them. It
 * does between their digits and commas. */
static int is_joined(uint32_t c) {
    if (c == 0x60C || c == 0x61B || c == 0x61F || (c >= 0x660 && c < 0x66A)) return 0;
    return (c >= 0x600 && c < 0x780) || (c >= 0x7C0 && c < 0x800) || (c >= 0x840 && c < 0x900) || (c >= 0x1800 && c < 0x18B0);
}

static void put(Store *store, int64_t number) {
    store->out = grown(store->out, store->out_count, &store->out_room, sizeof *store->out);
    store->out[store->out_count++] = clamped(number);
}

/* The text in UTF-16, and where each unit is in the UTF-8. Both halves of a pair are at its start. CoreFoundation would
 * drop a U+FEFF at the start. */
static CFStringRef utf16_of(const uint8_t *utf8, size_t len, uint32_t *places) {
    UniChar *units = allocated(len, sizeof *units);
    size_t count = 0;
    for (size_t at = 0; at < len;) {
        uint32_t from = (uint32_t)at, c = utf8[at++];
        if (c >= 0x80) c &= c < 0xE0 ? 0x1F : c < 0xF0 ? 0x0F : 0x07;
        while (at < len && (utf8[at] & 0xC0) == 0x80) c = c << 6 | (utf8[at++] & 0x3F);
        places[count] = from;
        if (c < 0x10000) {
            units[count++] = (UniChar)c;
            continue;
        }
        places[count + 1] = from;
        units[count++] = (UniChar)(0xD7C0 + (c >> 10));
        units[count++] = (UniChar)(0xDC00 | (c & 0x3FF));
    }
    CFStringRef text = CFStringCreateWithCharacters(0, units, (CFIndex)count);
    free(units);
    return text;
}

/* A cluster in the order of the text. */
typedef struct {
    size_t first, end; /* its pieces, counted from the start of the text */
    CFIndex from;
    double raw_left;
    int64_t left, advance, spacing;
    uint32_t face;
    int is_invisible;
} Cluster;

/* Adds a cluster, or several: each invisible character is one of its own, also if CoreText gave it no glyph. */
static void add_cluster(CFStringRef text, Cluster cluster, CFIndex to, Cluster *clusters, size_t *count) {
    int has_glyphs = 0;
    for (CFIndex at = cluster.from; at < to;) {
        CFIndex from = at;
        while (at < to && !is_invisible(CFStringGetCharacterAtIndex(text, at))) at++;
        if (at > from) {
            Cluster each = {.first = has_glyphs ? cluster.end : cluster.first, .end = cluster.end, .from = from};
            clusters[(*count)++] = each;
            has_glyphs = 1;
        }
        if (at < to) {
            size_t place = has_glyphs ? cluster.end : cluster.first;
            clusters[(*count)++] = (Cluster){.first = place, .end = place, .from = at++, .is_invisible = 1};
        }
    }
    /* The glyphs of invisible characters are not drawn, but they count as pieces. */
    if (!has_glyphs && *count > 0) clusters[*count - 1].end = cluster.end;
}

/* A cluster starts where all glyphs before it belong to earlier text, and all after it to later text. */
static Cluster *clusters_of(CFStringRef text, const Piece *pieces, size_t count, int is_right_to_left, size_t *found) {
    CFIndex length = CFStringGetLength(text);
    Cluster *clusters = allocated((size_t)length, sizeof *clusters);
    CFIndex *least = allocated(count + 1, sizeof *least);
    least[count] = length;
    for (size_t i = count; i-- > 0;) {
        CFIndex at = pieces[is_right_to_left ? count - 1 - i : i].at;
        least[i] = at < least[i + 1] ? at : least[i + 1];
    }
    /* Text that has no glyphs is one cluster without any. */
    *found = 0;
    Cluster open = {0};
    CFIndex most = -1;
    for (size_t i = 0; i < count; i++) {
        if (i > 0 && least[i] > most && CFStringGetRangeOfComposedCharactersAtIndex(text, least[i]).location == least[i]) {
            open.end = i;
            add_cluster(text, open, least[i], clusters, found);
            open = (Cluster){.first = i, .from = least[i]};
        }
        CFIndex at = pieces[is_right_to_left ? count - 1 - i : i].at;
        if (at > most) most = at;
    }
    open.end = count;
    add_cluster(text, open, length, clusters, found);
    free(least);
    return clusters;
}

uint64_t breact_coretext_shape(uint64_t handle, uint32_t number, uint32_t scale, const uint8_t *utf8, size_t len, int32_t is_right_to_left,
                               int32_t has_letter_spacing) {
    Store *store = (Store *)(uintptr_t)handle;
    store->out_count = 0;
    put(store, 0);
    if (len == 0 || number >= store->font_count || scale == 0) return store->out_count;
    uint32_t *places = allocated(len, sizeof *places);
    CFStringRef text = utf16_of(utf8, len, places);
    void *pool = objc_autoreleasePoolPush();
    Font font = store->fonts[number];
    int64_t letter_spacing = has_letter_spacing ? font.letter_spacing : 0;
    CTLineRef line = line_of(text, font, is_right_to_left, letter_spacing == 0);
    size_t count, cluster_count;
    Piece *pieces = pieces_of(store, line, font, scale, &count);
    Cluster *clusters = clusters_of(text, pieces, count, is_right_to_left, &cluster_count);
    double unit_px = font.size > 0 ? 1000 : 0;

    /* Totals are rounded, so a word is off by at most half a thousandth. */
    double total = 0;
    int64_t given = 0;
    for (size_t i = 0; i < cluster_count; i++) {
        Cluster *each = &clusters[i];
        UniChar unit = CFStringGetCharacterAtIndex(text, each->from);
        if (each->is_invisible) continue;
        for (size_t j = each->first; j < each->end; j++) {
            Piece piece = pieces[is_right_to_left ? count - 1 - j : j];
            total += piece.advance * unit_px;
            if (each->face == 0 && piece.face != font.face) each->face = piece.face;
        }
        int64_t rounded = llround(total);
        each->spacing = is_joined(unit) ? 0 : letter_spacing;
        each->advance = clamped(rounded - given + each->spacing);
        given = rounded;
    }
    /* From the left, where a cluster from right to left has its letter-spacing. */
    double raw_left = 0;
    int64_t left = 0;
    for (size_t i = 0; i < cluster_count; i++) {
        Cluster *each = &clusters[is_right_to_left ? cluster_count - 1 - i : i];
        each->raw_left = raw_left;
        each->left = left + (is_right_to_left ? each->spacing : 0);
        for (size_t j = each->first; j < each->end; j++) raw_left += pieces[is_right_to_left ? count - 1 - j : j].advance;
        left += each->advance;
    }

    store->out[0] = (int32_t)cluster_count;
    for (size_t i = 0; i < cluster_count; i++) {
        put(store, places[clusters[i].from]);
        put(store, clusters[i].advance);
        put(store, clusters[i].face);
    }
    for (size_t i = 0; i < cluster_count; i++) {
        const Cluster *each = &clusters[is_right_to_left ? cluster_count - 1 - i : i];
        if (each->is_invisible || font.size == 0) continue;
        size_t from = is_right_to_left ? count - each->end : each->first;
        for (size_t j = from; j < from + each->end - each->first; j++) {
            if (pieces[j].id == NO_GLYPH) continue;
            put(store, places[each->from]);
            put(store, pieces[j].face);
            put(store, pieces[j].id);
            put(store, each->left + llround((pieces[j].x - each->raw_left) * unit_px));
            put(store, -llround(pieces[j].y * unit_px));
        }
    }
    free(clusters);
    free(places);
    free(pieces);
    if (line) CFRelease(line);
    objc_autoreleasePoolPop(pool);
    CFRelease(text);
    return store->out_count;
}

void breact_coretext_take(uint64_t handle, int32_t *out, size_t len) {
    Store *store = (Store *)(uintptr_t)handle;
    if (len > store->out_count) len = store->out_count;
    if (len > 0) memcpy(out, store->out, len * sizeof *out);
}

/* ---------- Drawing ---------- */

typedef struct {
    int64_t left, top, right, bottom;
} Box;

/* The device px that a glyph may touch, or an empty box. Smoothing makes it a bit larger than its outline. */
static Box box_of(CTFontRef font, CGGlyph glyph, double scale, double shift) {
    CGRect bounds = CTFontGetBoundingRectsForGlyphs(font, kCTFontOrientationHorizontal, &glyph, 0, 1);
    double left = CGRectGetMinX(bounds) * scale + shift, right = CGRectGetMaxX(bounds) * scale + shift;
    double top = -CGRectGetMaxY(bounds) * scale, bottom = -CGRectGetMinY(bounds) * scale;
    /* Written so that no number at all is refused too. */
    if (!(right > left && bottom > top && right - left <= MOST_PIXELS && bottom - top <= MOST_PIXELS)) return (Box){0};
    if (!(fabs(left) < 1e6 && fabs(top) < 1e6)) return (Box){0};
    return (Box){(int64_t)floor(left) - 2, (int64_t)floor(top) - 2, (int64_t)ceil(right) + 2, (int64_t)ceil(bottom) + 2};
}

/* Draws the glyph into `pixels`: black on white, or in its colors on nothing. */
static int draw(CTFontRef font, CGGlyph glyph, double scale, double shift, Box box, int is_color, int is_smooth, uint8_t *pixels) {
    size_t width = (size_t)(box.right - box.left), height = (size_t)(box.bottom - box.top);
    CGColorSpaceRef space = CGColorSpaceCreateWithName(is_color ? kCGColorSpaceSRGB : kCGColorSpaceGenericGrayGamma2_2);
    uint32_t info = is_color ? (uint32_t)kCGImageAlphaPremultipliedFirst | (uint32_t)kCGBitmapByteOrder32Little : (uint32_t)kCGImageAlphaNone;
    CGContextRef context = CGBitmapContextCreate(pixels, width, height, 8, width * (is_color ? 4 : 1), space, info);
    CGColorSpaceRelease(space);
    if (!context) return 0;
    if (!is_color) memset(pixels, 255, width * height);
    CGContextSetAllowsFontSmoothing(context, true);
    CGContextSetShouldSmoothFonts(context, is_smooth);
    CGContextSetAllowsFontSubpixelPositioning(context, true);
    CGContextSetShouldSubpixelPositionFonts(context, true);
    CGContextSetAllowsFontSubpixelQuantization(context, false);
    CGContextSetShouldSubpixelQuantizeFonts(context, false);
    CGContextTranslateCTM(context, (double)-box.left + shift, (double)box.bottom);
    CGContextScaleCTM(context, scale, scale);
    CTFontDrawGlyphs(font, &glyph, &CGPointZero, 1, context);
    CGContextRelease(context);
    return 1;
}

static int is_empty(const uint8_t *bytes, size_t count, size_t step, size_t size) {
    for (size_t i = 0; i < count; i++) {
        for (size_t j = 0; j < size; j++) {
            if (bytes[i * step + j]) return 0;
        }
    }
    return 1;
}

/* Moves the part that is not empty to the start of `pixels`. */
static Box trimmed(uint8_t *pixels, Box box, size_t size) {
    size_t row = (size_t)(box.right - box.left) * size, height = (size_t)(box.bottom - box.top), first = 0;
    while (first < height && is_empty(pixels + first * row, row, 1, 1)) first++;
    if (first == height) return (Box){0};
    while (is_empty(pixels + (height - 1) * row, row, 1, 1)) height--;
    size_t from = 0, to = row;
    while (is_empty(pixels + first * row + from, height - first, row, size)) from += size;
    while (is_empty(pixels + first * row + to - size, height - first, row, size)) to -= size;
    for (size_t y = first; y < height; y++) memmove(pixels + (y - first) * (to - from), pixels + y * row + from, to - from);
    return (Box){box.left + (int64_t)(from / size), box.top + (int64_t)first, box.left + (int64_t)(to / size), box.top + (int64_t)height};
}

uint64_t breact_coretext_mask(uint64_t handle, uint32_t number, uint32_t id, uint32_t thousandths, uint32_t place, uint32_t shade,
                              int32_t *out, size_t len) {
    Store *store = (Store *)(uintptr_t)handle;
    free(store->pixels);
    store->pixels = 0;
    store->pixel_count = 0;
    if (len < 5) return 0;
    memset(out, 0, 5 * sizeof *out);
    if (number == 0 || number > store->face_count || id >= NO_GLYPH || thousandths == 0) return 0;
    Face face = store->faces[number - 1];
    if (face.size == 0) return 0;
    void *pool = objc_autoreleasePoolPush();
    double scale = thousandths / 1000.0, shift = (place & 3) / 4.0;
    int is_color = (CTFontGetSymbolicTraits(face.font) & kCTFontTraitColorGlyphs) != 0;
    size_t size = is_color ? 4 : 1;
    CTFontRef font = CFRetain(face.font);
    if (is_color) {
        /* Emoji have other proportions when they are small, and it is the size on the screen that counts. */
        CFRelease(font);
        font = CTFontCreateCopyWithAttributes(face.font, points(face.size) * scale, 0, 0);
        scale = 1;
        /* Browsers place letters at quarters of a px, but emoji at whole ones. */
        shift = (place & 3) >= 2;
    }
    Box box = box_of(font, (CGGlyph)id, scale, shift);
    if (box.right > box.left) {
        size_t count = (size_t)(box.right - box.left) * (size_t)(box.bottom - box.top) * size;
        store->pixels = allocated(count, 1);
        const uint8_t *curve = store->curves[shade < SHADES ? shade : SHADES - 1];
        if (!draw(font, (CGGlyph)id, scale, shift, box, is_color, shade > 0, store->pixels)) count = 0;
        for (size_t i = 0; !is_color && i < count; i++) store->pixels[i] = curve[255 - store->pixels[i]];
        box = count ? trimmed(store->pixels, box, size) : (Box){0};
        /* The smoothing and the place can add a px to the outline. */
        if (box.right - box.left > MOST_PIXELS || box.bottom - box.top > MOST_PIXELS) box = (Box){0};
        store->pixel_count = (size_t)(box.right - box.left) * (size_t)(box.bottom - box.top) * size;
    }
    if (store->pixel_count > 0) {
        out[0] = (int32_t)box.left;
        out[1] = (int32_t)box.top;
        out[2] = (int32_t)(box.right - box.left);
        out[3] = (int32_t)(box.bottom - box.top);
        out[4] = is_color;
    }
    CFRelease(font);
    objc_autoreleasePoolPop(pool);
    return store->pixel_count;
}

void breact_coretext_take_pixels(uint64_t handle, uint8_t *out, size_t len) {
    Store *store = (Store *)(uintptr_t)handle;
    if (len > store->pixel_count) len = store->pixel_count;
    if (len > 0) memcpy(out, store->pixels, len);
}
