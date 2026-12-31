// Draws the frames of breact.paint with Metal, in a pass of its own at the end of Blood's frame.
//
// Blood calls `pass` for each frame it presents, with its command buffer and target. We draw into a view of
// the target without the sRGB conversion, so colors mix as they do in CSS.
//
// Whatever the GPU reads never changes: each frame has a new buffer, and glyphs reach an atlas with a copy on
// the GPU, in order with the frames. Command buffers keep what they use alive.
//
// The Blood side has checked all indexes and sizes before they come here.
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <stdatomic.h>
#include <stdint.h>
#include <string.h>

typedef void (*PostPass)(void *ctx, void *device, void *commands, void *target, uint32_t width, uint32_t height, float scale);
void blood_mac_set_post_pass(uint64_t host, PostPass pass, void *ctx);

enum { DRAW_QUADS = 1, DRAW_GLYPHS, DRAW_COLOR_GLYPHS, LAYER_START, LAYER_END };
enum { MAX_LAYERS = 8 };

// Why the last pass drew nothing. As `RenderError` in renderer.blood.
enum { FAILED_NONE = 0, FAILED_SHADERS, FAILED_MEMORY, FAILED_TARGET, FAILED_GPU };

typedef struct { uint32_t kind, from, to; float opacity; float bounds[4]; } Step;
typedef struct { uint32_t x, y, width, height; } Part;

enum { QUAD_BYTES = 64, SPRITE_BYTES = 32, CLIP_BYTES = 64 };
_Static_assert(sizeof(Step) == 32, "Step is as in breact.paint");

static NSString *const SHADERS = @R"MSL(
#include <metal_stdlib>
using namespace metal;

constant uint NO_CLIP = 0xFFFFFFFF;

struct Quad { float4 rect, radius, border; uint fill, border_color, clip; float opacity; };
struct Sprite { float4 rect; float2 uv; uint color, clip; };
struct Clip { float4 bounds, rect, radius; uint is_round, outer, pad0, pad1; };
struct Corner { float4 at [[position]]; uint id [[flat]]; };

static float4 color(uint rgba) { return unpack_unorm4x8_to_float(rgba).wzyx; }
static float4 multiplied(float4 c) { return float4(c.rgb * c.a, c.a); }

// The corner `n` of what is in both, or a point if nothing is.
static float4 corner(uint n, float4 rect, float4 bounds, float2 target) {
    float2 from = max(rect.xy, bounds.xy);
    float2 to = max(min(rect.xy + rect.zw, bounds.zw), from);
    float2 at = select(from, to, bool2(n & 1, n & 2));
    return float4(at.x / target.x * 2 - 1, 1 - at.y / target.y * 2, 0, 1);
}

// How much of the px around `p` is outside of a corner. `p` leads from the middle of its ellipse outwards.
static float cut_off(float2 p, float2 r) {
    if (any(p <= -0.5) || any(r <= 0)) return 0;
    // Slices go across the edge: along y where it is flat, and along x where it is steep.
    if (p.x * r.y > p.y * r.x) { p = p.yx; r = r.yx; }
    float part = 0;
    for (int i = 0; i < 8; i++) {
        float x = max(p.x + (i - 3.5) / 8, 0.0) / r.x;
        part += saturate(p.y + 0.5 - r.y * sqrt(max(1 - x * x, 0.0)));
    }
    return part / 8;
}

// How much of a px is in a box. Its edges are on whole px. The radii are for the corners top left, top right,
// bottom right, bottom left.
static float in_round(float2 p, float2 from, float2 to, float2 r0, float2 r1, float2 r2, float2 r3) {
    if (any(p < from) || any(p > to)) return 0;
    float cut = cut_off(float2(from.x + r0.x - p.x, from.y + r0.y - p.y), r0);
    cut += cut_off(float2(p.x - to.x + r1.x, from.y + r1.y - p.y), r1);
    cut += cut_off(float2(p.x - to.x + r2.x, p.y - to.y + r2.y), r2);
    cut += cut_off(float2(from.x + r3.x - p.x, p.y - to.y + r3.y), r3);
    return saturate(1 - cut);
}

static float in_clips(float2 p, uint at, device const Clip *clips) {
    float part = 1;
    while (at != NO_CLIP) {
        device const Clip &clip = clips[at];
        if (clip.is_round) {
            float4 r = clip.radius;
            part *= in_round(p, clip.rect.xy, clip.rect.xy + clip.rect.zw, r.xx, r.yy, r.zz, r.ww);
        }
        at = clip.outer;
    }
    return part;
}

vertex Corner quad_corner(uint n [[vertex_id]], uint id [[instance_id]], constant float2 &target [[buffer(0)]],
                          device const Quad *quads [[buffer(1)]], device const Clip *clips [[buffer(2)]]) {
    return { corner(n, quads[id].rect, clips[quads[id].clip].bounds, target), id };
}

fragment float4 quad_px(Corner in [[stage_in]], device const Quad *quads [[buffer(1)]], device const Clip *clips [[buffer(2)]]) {
    device const Quad &quad = quads[in.id];
    float2 p = in.at.xy;
    float4 r = quad.radius, b = quad.border;
    float2 from = quad.rect.xy, to = from + quad.rect.zw;
    float all = in_round(p, from, to, r.xx, r.yy, r.zz, r.ww);
    float inner = min(all, in_round(p, from + b.wx, to - b.yz, max(r.xx - b.wx, 0), max(r.yy - b.yx, 0), max(r.zz - b.yz, 0), max(r.ww - b.wz, 0)));
    float4 fill = multiplied(color(quad.fill)), border = multiplied(color(quad.border_color));
    // The fill goes on below the border.
    float4 ring = border + fill * (1 - border.a);
    return (ring * (all - inner) + fill * inner) * in_clips(p, quad.clip, clips) * quad.opacity;
}

vertex Corner sprite_corner(uint n [[vertex_id]], uint id [[instance_id]], constant float2 &target [[buffer(0)]],
                            device const Sprite *sprites [[buffer(1)]], device const Clip *clips [[buffer(2)]]) {
    return { corner(n, sprites[id].rect, clips[sprites[id].clip].bounds, target), id };
}

fragment float4 glyph_px(Corner in [[stage_in]], device const Sprite *sprites [[buffer(1)]],
                         device const Clip *clips [[buffer(2)]], texture2d<float> atlas [[texture(0)]]) {
    device const Sprite &sprite = sprites[in.id];
    float part = atlas.read(uint2(in.at.xy - sprite.rect.xy + sprite.uv)).r;
    return multiplied(color(sprite.color)) * part * in_clips(in.at.xy, sprite.clip, clips);
}

fragment float4 color_glyph_px(Corner in [[stage_in]], device const Sprite *sprites [[buffer(1)]],
                               device const Clip *clips [[buffer(2)]], texture2d<float> atlas [[texture(0)]]) {
    device const Sprite &sprite = sprites[in.id];
    float4 texel = atlas.read(uint2(in.at.xy - sprite.rect.xy + sprite.uv));
    return texel * color(sprite.color).a * in_clips(in.at.xy, sprite.clip, clips);
}

vertex float4 layer_corner(uint n [[vertex_id]], constant float2 &target [[buffer(0)]], constant float4 &bounds [[buffer(1)]]) {
    return corner(n, float4(bounds.xy, bounds.zw - bounds.xy), bounds, target);
}

fragment float4 layer_px(float4 at [[position]], constant float &opacity [[buffer(0)]], texture2d<float> layer [[texture(0)]]) {
    return layer.read(uint2(at.xy)) * opacity;
}
)MSL";

@interface BreactAtlas : NSObject {
@public
    uint32_t version, size, bytes;
    id<MTLTexture> texture;
    // Copies that wait for the next pass: the px of all parts, one after the other.
    NSMutableData *pixels, *parts;
}
@end
@implementation BreactAtlas
@end

@interface BreactShaders : NSObject {
@public
    id<MTLDevice> device;
    // `layer` is the last one, and nil if any could not be made.
    id<MTLRenderPipelineState> quads, glyphs, colorGlyphs, layer;
}
@end
@implementation BreactShaders
@end

static uint32_t shaderSets;

@interface BreactRenderer : NSObject {
@public
    id<MTLDevice> device;
    id<MTLTexture> layers[MAX_LAYERS];
    BreactAtlas *atlases[2];
    // The frame, and the buffer with it once a pass has made one.
    NSMutableData *tables;
    NSData *steps;
    size_t spritesAt, clipsAt;
    uint32_t background;
    bool hasFrame;
    id<MTLBuffer> buffer;
    // What the last pass saw.
    uint64_t passes, width, height, format, failed;
    _Atomic bool gpuFailed;
    // For tests: why the next pass fails, or 0.
    uint64_t driven;
}
@end

// How many there are, for tests. The GPU may still end a frame of one that is closed, on a thread of its own.
static _Atomic uint32_t liveRenderers;

@implementation BreactRenderer
- (instancetype)init {
    self = [super init];
    liveRenderers++;
    return self;
}
- (void)dealloc { liveRenderers--; }
@end

static id<MTLRenderPipelineState> pipeline(id<MTLDevice> device, id<MTLLibrary> library, NSString *vertex, NSString *fragment) {
    MTLRenderPipelineDescriptor *d = [MTLRenderPipelineDescriptor new];
    d.vertexFunction = [library newFunctionWithName:vertex];
    d.fragmentFunction = [library newFunctionWithName:fragment];
    MTLRenderPipelineColorAttachmentDescriptor *color = d.colorAttachments[0];
    color.pixelFormat = MTLPixelFormatBGRA8Unorm;
    color.blendingEnabled = YES;
    color.sourceRGBBlendFactor = color.sourceAlphaBlendFactor = MTLBlendFactorOne;
    color.destinationRGBBlendFactor = color.destinationAlphaBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
    return [device newRenderPipelineStateWithDescriptor:d error:nil];
}

// All windows of a device share one set, which stays. A virtual GPU keeps memory of each set that has drawn, also when
// it is gone. It needs no lock: Blood calls the pass on the thread that shows a frame or reads the pixels, and its
// compiler refuses a `fork` that does so, as neither service of a window is `shareable`.
static BreactShaders *shadersOf(id<MTLDevice> device) {
    static BreactShaders *all;
    if (all && all->device == device) return all;
    all = [BreactShaders new];
    all->device = device;
    shaderSets++;
    NSError *error = nil;
    id<MTLLibrary> library = [device newLibraryWithSource:SHADERS options:nil error:&error];
    if (!library) {
        NSLog(@"breact: the shaders do not compile: %@", error);
        return all;
    }
    all->quads = pipeline(device, library, @"quad_corner", @"quad_px");
    all->glyphs = pipeline(device, library, @"sprite_corner", @"glyph_px");
    all->colorGlyphs = pipeline(device, library, @"sprite_corner", @"color_glyph_px");
    if (all->quads && all->glyphs && all->colorGlyphs) all->layer = pipeline(device, library, @"layer_corner", @"layer_px");
    return all;
}

static id<MTLTexture> makeTexture(id<MTLDevice> device, MTLPixelFormat format, NSUInteger width, NSUInteger height, MTLTextureUsage usage) {
    MTLTextureDescriptor *d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:format width:width height:height mipmapped:NO];
    d.usage = usage;
    d.storageMode = MTLStorageModePrivate;
    return [device newTextureWithDescriptor:d];
}

// Copies the new glyphs into the texture, before anything of this frame reads it.
static bool fillAtlas(id<MTLDevice> device, BreactAtlas *atlas, id<MTLCommandBuffer> commands) {
    if (atlas->pixels.length == 0) return true;
    if (!atlas->texture) {
        MTLPixelFormat format = atlas->bytes == 4 ? MTLPixelFormatBGRA8Unorm : MTLPixelFormatR8Unorm;
        atlas->texture = makeTexture(device, format, atlas->size, atlas->size, MTLTextureUsageShaderRead);
    }
    id<MTLBuffer> from = [device newBufferWithBytes:atlas->pixels.bytes length:atlas->pixels.length options:MTLResourceStorageModeShared];
    id<MTLBlitCommandEncoder> copy = atlas->texture && from ? [commands blitCommandEncoder] : nil;
    if (!copy) return false;
    const Part *parts = atlas->parts.bytes;
    size_t offset = 0;
    for (size_t i = 0; i < atlas->parts.length / sizeof(Part); i++) {
        size_t row = (size_t)parts[i].width * atlas->bytes;
        [copy copyFromBuffer:from sourceOffset:offset sourceBytesPerRow:row sourceBytesPerImage:row * parts[i].height
                  sourceSize:MTLSizeMake(parts[i].width, parts[i].height, 1)
                   toTexture:atlas->texture destinationSlice:0 destinationLevel:0
           destinationOrigin:MTLOriginMake(parts[i].x, parts[i].y, 0)];
        offset += row * parts[i].height;
    }
    [copy endEncoding];
    atlas->pixels.length = atlas->parts.length = 0;
    return true;
}

static id<MTLRenderCommandEncoder> startPass(BreactRenderer *r, id<MTLCommandBuffer> commands, id<MTLTexture> target, MTLLoadAction load, MTLClearColor clear) {
    MTLRenderPassDescriptor *d = [MTLRenderPassDescriptor renderPassDescriptor];
    d.colorAttachments[0].texture = target;
    d.colorAttachments[0].loadAction = load;
    d.colorAttachments[0].storeAction = MTLStoreActionStore;
    d.colorAttachments[0].clearColor = clear;
    id<MTLRenderCommandEncoder> pass = [commands renderCommandEncoderWithDescriptor:d];
    float size[2] = { target.width, target.height };
    [pass setVertexBytes:size length:sizeof size atIndex:0];
    [pass setVertexBuffer:r->buffer offset:r->clipsAt atIndex:2];
    [pass setFragmentBuffer:r->buffer offset:r->clipsAt atIndex:2];
    return pass;
}

static MTLClearColor opaque(uint32_t rgba) {
    // The window is opaque: a background that is not lies on white.
    double a = (rgba & 255) / 255.0;
    double (^on_white)(int) = ^(int shift) { return (rgba >> shift & 255) / 255.0 * a + 1 - a; };
    return MTLClearColorMake(on_white(24), on_white(16), on_white(8), 1);
}

static uint64_t drawFrame(BreactRenderer *r, id<MTLDevice> device, id<MTLCommandBuffer> commands, id<MTLTexture> target) {
    BreactShaders *shaders = shadersOf(device);
    if (!shaders->layer) return FAILED_SHADERS;
    if (target.pixelFormat != MTLPixelFormatBGRA8Unorm_sRGB) return FAILED_TARGET;
    // What we have is on another GPU. After this error, everything is made again.
    if (r->device && r->device != device) return FAILED_GPU;
    r->device = device;
    uint64_t driven = r->driven;
    r->driven = FAILED_NONE;
    if (driven) return driven;
    if (!r->buffer) r->buffer = [device newBufferWithBytes:r->tables.bytes length:r->tables.length options:MTLResourceStorageModeShared];
    if (!r->buffer) return FAILED_MEMORY;
    for (int i = 0; i < 2; i++) if (!fillAtlas(device, r->atlases[i], commands)) return FAILED_MEMORY;
    // Before the first pass, so that a frame is drawn as a whole or not at all.
    const Step *steps = r->steps.bytes;
    size_t count = r->steps.length / sizeof(Step), depth = 0;
    for (size_t i = 0; i < count; i++) {
        if (steps[i].kind == LAYER_END) depth--;
        if (steps[i].kind != LAYER_START) continue;
        id<MTLTexture> layer = r->layers[depth];
        if (layer.width != target.width || layer.height != target.height) {
            layer = makeTexture(device, MTLPixelFormatBGRA8Unorm, target.width, target.height, MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead);
            if (!layer) return FAILED_MEMORY;
            r->layers[depth] = layer;
        }
        depth++;
    }
    id<MTLTexture> view = [target newTextureViewWithPixelFormat:MTLPixelFormatBGRA8Unorm];
    id<MTLRenderCommandEncoder> pass = view ? startPass(r, commands, view, MTLLoadActionClear, opaque(r->background)) : nil;
    if (!pass) return FAILED_TARGET;
    for (size_t i = 0; i < count; i++) {
        const Step *step = &steps[i];
        if (step->kind == LAYER_START) {
            [pass endEncoding];
            pass = startPass(r, commands, r->layers[depth++], MTLLoadActionClear, MTLClearColorMake(0, 0, 0, 0));
        } else if (step->kind == LAYER_END) {
            [pass endEncoding];
            depth--;
            pass = startPass(r, commands, depth ? r->layers[depth - 1] : view, MTLLoadActionLoad, MTLClearColorMake(0, 0, 0, 0));
            [pass setRenderPipelineState:shaders->layer];
            [pass setVertexBytes:step->bounds length:sizeof step->bounds atIndex:1];
            [pass setFragmentBytes:&step->opacity length:sizeof step->opacity atIndex:0];
            [pass setFragmentTexture:r->layers[depth] atIndex:0];
            [pass drawPrimitives:MTLPrimitiveTypeTriangleStrip vertexStart:0 vertexCount:4];
        } else {
            size_t table = step->kind == DRAW_QUADS ? 0 : r->spritesAt;
            [pass setRenderPipelineState:step->kind == DRAW_QUADS ? shaders->quads : step->kind == DRAW_GLYPHS ? shaders->glyphs : shaders->colorGlyphs];
            if (step->kind != DRAW_QUADS) [pass setFragmentTexture:r->atlases[step->kind == DRAW_COLOR_GLYPHS]->texture atIndex:0];
            [pass setVertexBuffer:r->buffer offset:table atIndex:1];
            [pass setFragmentBuffer:r->buffer offset:table atIndex:1];
            [pass drawPrimitives:MTLPrimitiveTypeTriangleStrip vertexStart:0 vertexCount:4 instanceCount:step->to - step->from baseInstance:step->from];
        }
    }
    [pass endEncoding];
    return FAILED_NONE;
}

static void drawPass(void *ctx, void *device, void *buffer, void *texture, uint32_t width, uint32_t height, float scale) {
    (void)width; (void)height; (void)scale;
    @autoreleasepool {
        BreactRenderer *r = (__bridge BreactRenderer *)ctx;
        id<MTLCommandBuffer> commands = (__bridge id<MTLCommandBuffer>)buffer;
        id<MTLTexture> target = (__bridge id<MTLTexture>)texture;
        r->passes++;
        r->width = target.width;
        r->height = target.height;
        r->format = target.pixelFormat;
        r->failed = FAILED_NONE;
        if (!r->hasFrame) return;
        r->failed = drawFrame(r, (__bridge id<MTLDevice>)device, commands, target);
        [commands addCompletedHandler:^(id<MTLCommandBuffer> done) {
            if (done.status == MTLCommandBufferStatusError) atomic_store(&r->gpuFailed, true);
        }];
    }
}

// Forgets the frame, the glyphs and all errors.
static void restart(BreactRenderer *r) {
    r->device = nil;
    for (int i = 0; i < MAX_LAYERS; i++) r->layers[i] = nil;
    for (int i = 0; i < 2; i++) {
        BreactAtlas *atlas = r->atlases[i] = [BreactAtlas new];
        atlas->bytes = i ? 4 : 1;
        atlas->pixels = [NSMutableData new];
        atlas->parts = [NSMutableData new];
    }
    r->hasFrame = false;
    r->buffer = nil;
    r->failed = FAILED_NONE;
    atomic_store(&r->gpuFailed, false);
}

uint64_t breact_host_renderer_open(uint64_t host) {
    BreactRenderer *r = [BreactRenderer new];
    restart(r);
    void *ctx = (void *)CFBridgingRetain(r);
    blood_mac_set_post_pass(host, drawPass, ctx);
    return (uint64_t)ctx;
}

// After this returns, no pass runs. What the GPU still draws keeps its resources.
void breact_host_renderer_close(uint64_t renderer, uint64_t host) {
    blood_mac_set_post_pass(host, NULL, NULL);
    CFRelease((void *)renderer);
}

// After an error, the next frame comes with all glyphs again. What the GPU still draws keeps its resources.
void breact_host_renderer_restart(uint64_t renderer) {
    @autoreleasepool { restart((__bridge BreactRenderer *)(void *)renderer); }
}

// Takes over the glyphs of an atlas (0 for coverage, 1 for colors) that the renderer does not have.
void breact_host_renderer_add_glyphs(uint64_t renderer, uint32_t which, uint32_t version, uint32_t size,
                                     const uint8_t *pixels, uint64_t length, const Part *parts, uint64_t count) {
    (void)length;
    @autoreleasepool {
        BreactAtlas *atlas = ((__bridge BreactRenderer *)(void *)renderer)->atlases[which];
        if (atlas->version != version || atlas->size != size) {
            atlas->version = version;
            atlas->size = size;
            atlas->texture = nil;
            atlas->pixels.length = atlas->parts.length = 0;
        }
        [atlas->parts appendBytes:parts length:count * sizeof(Part)];
        for (uint64_t i = 0; i < count; i++) {
            const uint8_t *from = pixels + ((size_t)parts[i].y * size + parts[i].x) * atlas->bytes;
            for (uint32_t y = 0; y < parts[i].height; y++) {
                [atlas->pixels appendBytes:from + (size_t)y * size * atlas->bytes length:(size_t)parts[i].width * atlas->bytes];
            }
        }
    }
}

// The next passes draw this. All tables are copied.
void breact_host_renderer_set_frame(uint64_t renderer, uint32_t background, const void *quads, uint64_t quadCount,
                                    const void *sprites, uint64_t spriteCount, const void *clips, uint64_t clipCount,
                                    const Step *steps, uint64_t stepCount) {
    @autoreleasepool {
        BreactRenderer *r = (__bridge BreactRenderer *)(void *)renderer;
        r->background = background;
        // Quads first, then sprites, then clips. There is always a clip, so the buffer is never empty.
        r->spritesAt = quadCount * QUAD_BYTES;
        r->clipsAt = r->spritesAt + spriteCount * SPRITE_BYTES;
        r->tables = [NSMutableData dataWithCapacity:r->clipsAt + clipCount * CLIP_BYTES];
        if (quadCount) [r->tables appendBytes:quads length:quadCount * QUAD_BYTES];
        if (spriteCount) [r->tables appendBytes:sprites length:spriteCount * SPRITE_BYTES];
        [r->tables appendBytes:clips length:clipCount * CLIP_BYTES];
        r->steps = [NSData dataWithBytes:steps length:stepCount * sizeof(Step)];
        r->buffer = nil;
        r->hasFrame = true;
    }
}

// What the last pass saw: passes so far, width, height, format, why it failed. An error of the GPU comes later, and
// stays until the renderer starts anew.
void breact_host_renderer_state(uint64_t renderer, uint64_t *out, uint64_t length) {
    BreactRenderer *r = (__bridge BreactRenderer *)(void *)renderer;
    if (length < 5) return;
    out[0] = r->passes;
    out[1] = r->width;
    out[2] = r->height;
    out[3] = r->format;
    out[4] = r->failed ? r->failed : atomic_load(&r->gpuFailed) ? FAILED_GPU : FAILED_NONE;
}

// For tests: the next pass fails with this error, or for FAILED_GPU one that is already with the GPU.
void breact_host_drive_fail(uint64_t renderer, uint32_t error) {
    BreactRenderer *r = (__bridge BreactRenderer *)(void *)renderer;
    if (error == FAILED_GPU) atomic_store(&r->gpuFailed, true);
    else r->driven = error;
}

// For tests: the bytes of glyphs that wait for the next pass.
uint64_t breact_host_drive_waiting(uint64_t renderer) {
    BreactRenderer *r = (__bridge BreactRenderer *)(void *)renderer;
    return r->atlases[0]->pixels.length + r->atlases[1]->pixels.length;
}

// For tests: how often the shaders were made.
uint32_t breact_host_drive_shader_sets(void) { return shaderSets; }
uint32_t breact_host_drive_live_renderers(void) { return liveRenderers; }
