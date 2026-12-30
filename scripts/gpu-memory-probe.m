// Temporary: what this Mac's GPU keeps of frames that are gone. It has none of our code.
#import <Metal/Metal.h>
#include <malloc/malloc.h>
#include <unistd.h>

enum { DRAW = 1, VIEW = 2, QUEUE = 4, PURGE = 8, READ = 16 };

static void frame(id<MTLDevice> device, id<MTLCommandQueue> queue, int how) {
    MTLTextureDescriptor *d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm_sRGB width:300 height:200 mipmapped:NO];
    d.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
    d.storageMode = device.hasUnifiedMemory ? MTLStorageModeShared : MTLStorageModeManaged;
    id<MTLTexture> texture = [device newTextureWithDescriptor:d];
    if (how & QUEUE) queue = [device newCommandQueue];
    if (how & DRAW) {
        id<MTLTexture> target = how & VIEW ? [texture newTextureViewWithPixelFormat:MTLPixelFormatBGRA8Unorm] : texture;
        id<MTLCommandBuffer> commands = [queue commandBuffer];
        MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
        pass.colorAttachments[0].texture = target;
        pass.colorAttachments[0].loadAction = MTLLoadActionClear;
        pass.colorAttachments[0].storeAction = MTLStoreActionStore;
        [[commands renderCommandEncoderWithDescriptor:pass] endEncoding];
        [commands commit];
        [commands waitUntilCompleted];
    }
    if (how & READ) {
        static char px[300 * 200 * 4];
        [texture getBytes:px bytesPerRow:1200 fromRegion:MTLRegionMake2D(0, 0, 300, 200) mipmapLevel:0];
    }
    if (how & PURGE) [texture setPurgeableState:MTLPurgeableStateEmpty];
}

static long heap(void) { malloc_statistics_t all; malloc_zone_statistics(NULL, &all); return (long)(all.size_in_use / 1024); }

int main(void) {
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    id<MTLCommandQueue> queue = [device newCommandQueue];
    printf("%s, unified %d\n", device.name.UTF8String, device.hasUnifiedMemory);
    const int all[] = { 0, READ, DRAW, DRAW | READ, DRAW | VIEW, DRAW | QUEUE, DRAW | VIEW | QUEUE, DRAW | VIEW | QUEUE | PURGE };
    for (size_t i = 0; i < sizeof all / sizeof *all; i++) {
        long h = 0, g = 0;
        for (int n = 0; n < 40; n++) {
            @autoreleasepool { frame(device, queue, all[i]); }
            if (n == 9) { h = heap(); g = (long)(device.currentAllocatedSize / 1024); }
        }
        long now = (long)(device.currentAllocatedSize / 1024) - g;
        usleep(300000);
        printf("draw %d view %d queue %d purge %d read %d: 30 more frames leave heap %ld KiB, GPU %ld KiB, and %ld after 300 ms\n", !!(all[i] & DRAW), !!(all[i] & VIEW),
               !!(all[i] & QUEUE), !!(all[i] & PURGE), !!(all[i] & READ), heap() - h, now, (long)(device.currentAllocatedSize / 1024) - g);
    }
}
