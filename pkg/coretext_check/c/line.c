#include "line.h"

#include <CoreText/CoreText.h>
#include <string.h>

void breact_coretext_check_line(const uint8_t *font_name, size_t name_len, double size, double scale, const uint8_t *text,
                                size_t text_len, uint32_t width, uint32_t baseline, uint8_t *pixels, size_t len) {
    memset(pixels, 0, len);
    CFStringRef name = CFStringCreateWithBytes(0, font_name, (CFIndex)name_len, kCFStringEncodingUTF8, 0);
    CFStringRef string = CFStringCreateWithBytes(0, text, (CFIndex)text_len, kCFStringEncodingUTF8, 0);
    CTFontRef font = CTFontCreateWithName(name, size, 0);
    const void *key = kCTFontAttributeName, *value = font;
    CFDictionaryRef attributes = CFDictionaryCreate(0, &key, &value, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    CFAttributedStringRef attributed = CFAttributedStringCreate(0, string, attributes);
    CTLineRef line = CTLineCreateWithAttributedString(attributed);
    size_t height = len / 4 / width;
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef context = CGBitmapContextCreate(pixels, width, height, 8, (size_t)width * 4, space,
                                                 (uint32_t)kCGImageAlphaPremultipliedFirst | (uint32_t)kCGBitmapByteOrder32Little);
    CGContextSetShouldSmoothFonts(context, false);
    /* Glyphs go exactly to where they are, and not to whole px. */
    CGContextSetAllowsFontSubpixelPositioning(context, true);
    CGContextSetShouldSubpixelPositionFonts(context, true);
    CGContextSetAllowsFontSubpixelQuantization(context, false);
    CGContextSetShouldSubpixelQuantizeFonts(context, false);
    CGContextScaleCTM(context, scale, scale);
    CGContextSetTextPosition(context, 0, ((double)height - baseline) / scale);
    CTLineDraw(line, context);
    CGContextRelease(context);
    CGColorSpaceRelease(space);
    CFRelease(line);
    CFRelease(attributed);
    CFRelease(attributes);
    CFRelease(font);
    CFRelease(string);
    CFRelease(name);
}
