#include "Raster.h"
#include "skcms.h"
#include "src/webp/decode.h"
#include "src/webp/demux.h"

#include <jni.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#ifdef UMMKA_CARD_WEBP_CHECK
#include <android/log.h>
#include <sys/resource.h>
#include <sys/socket.h>
#endif

enum {
    CARD_OK = 0,
    CARD_INVALID = 1,
    CARD_STORAGE = 6,
    CARD_BOUNDS = 7,
    CARD_MAX_BYTES = 16 * 1024 * 1024,
    CARD_SOURCE_PIXELS = 33177600,
    CARD_OUTPUT_PIXELS = 1048576,
    MIRROR_X = 1,
    MIRROR_Y = 2,
    SWAP_AXES = 4
};

typedef struct {
    uint32_t x, y, width, height;
} CardRect;

static bool frame_inside(const WebPIterator *frame, uint32_t w, uint32_t h) {
    return frame->complete && frame->width > 0 && frame->height > 0 &&
        frame->x_offset >= 0 && frame->y_offset >= 0 &&
        (uint64_t)frame->x_offset + (uint32_t)frame->width <= w &&
        (uint64_t)frame->y_offset + (uint32_t)frame->height <= h;
}

static CardRect fitted_region(const WebPIterator *frame, uint32_t source_w, uint32_t source_h,
                              uint32_t width, uint32_t height) {
    uint64_t x = (uint32_t)frame->x_offset;
    uint64_t y = (uint32_t)frame->y_offset;
    uint32_t left = (uint32_t)(x * width / source_w);
    uint32_t top = (uint32_t)(y * height / source_h);
    uint32_t right = (uint32_t)(((x + (uint32_t)frame->width) * width + source_w - 1) / source_w);
    uint32_t bottom = (uint32_t)(((y + (uint32_t)frame->height) * height + source_h - 1) / source_h);
    return (CardRect){left, top, right - left, bottom - top};
}

static int decode_fragment(const WebPIterator *frame, CardRect area, uint8_t *pixels, uint32_t stride) {
    WebPDecoderConfig config;
    if (!WebPInitDecoderConfig(&config)) return CARD_INVALID;
    int32_t width = (int32_t)area.width;
    int32_t height = (int32_t)area.height;
    config.options.use_scaling = (width != frame->width || height != frame->height);
    config.options.scaled_width = width;
    config.options.scaled_height = height;
    config.output.colorspace = MODE_RGBA;
    config.output.is_external_memory = 1;
    config.output.u.RGBA.rgba = pixels;
    config.output.u.RGBA.stride = (int32_t)stride;
    config.output.u.RGBA.size = (size_t)(area.height - 1) * stride + area.width * 4;
    VP8StatusCode status = WebPDecode(frame->fragment.bytes, frame->fragment.size, &config);
    WebPFreeDecBuffer(&config.output);
    if (status == VP8_STATUS_OUT_OF_MEMORY) return CARD_STORAGE;
    return status == VP8_STATUS_OK ? CARD_OK : CARD_INVALID;
}

static bool convert_profile(const WebPDemuxer *source, uint8_t *pixels, CardRect area, uint32_t stride) {
    WebPChunkIterator chunk;
    if (!WebPDemuxGetChunk(source, "ICCP", 1, &chunk)) {
        return !(WebPDemuxGetI(source, WEBP_FF_FORMAT_FLAGS) & ICCP_FLAG);
    }
    skcms_ICCProfile profile;
    bool ok = skcms_Parse(chunk.chunk.bytes, chunk.chunk.size, &profile);
    for (uint32_t y = 0; ok && y < area.height; ++y) {
        uint8_t *row = pixels + (size_t)y * stride;
        ok = skcms_Transform(row, skcms_PixelFormat_RGBA_8888, skcms_AlphaFormat_Unpremul, &profile,
                             row, skcms_PixelFormat_RGBA_8888, skcms_AlphaFormat_Unpremul,
                             skcms_sRGB_profile(), area.width);
    }
    WebPDemuxReleaseChunkIterator(&chunk);
    return ok;
}

static bool write_pixels(int output, const uint32_t sizes[4], const uint8_t *pixels, int transform) {
    uint8_t header[16];
    for (size_t i = 0; i < 4; ++i) {
        for (uint32_t j = 0; j < 4; ++j) {
            header[i * 4 + j] = (uint8_t)(sizes[i] >> (8u * j));
        }
    }
    if (!ummka_write_raster(output, header, sizeof(header))) return false;
    uint32_t width = sizes[2];
    uint32_t height = sizes[3];
    if (!transform) return ummka_write_raster(output, pixels, (size_t)width * height * 4);

    // Keep the native decoder's straight alpha and avoid a second frame allocation.
    bool swapped = (transform & SWAP_AXES) != 0;
    uint32_t source_width = swapped ? height : width;
    uint8_t chunk[4096];
    size_t used = 0;
    for (uint32_t y = 0; y < height; ++y) {
        uint32_t fy = (transform & MIRROR_Y) ? height - y - 1 : y;
        for (uint32_t x = 0; x < width; ++x) {
            uint32_t fx = (transform & MIRROR_X) ? width - x - 1 : x;
            uint32_t sx = swapped ? fy : fx;
            uint32_t sy = swapped ? fx : fy;
            memcpy(chunk + used, pixels + ((size_t)sy * source_width + sx) * 4, 4);
            used += 4;
            if (used == sizeof(chunk)) {
                if (!ummka_write_raster(output, chunk, used)) return false;
                used = 0;
            }
        }
    }
    return used == 0 || ummka_write_raster(output, chunk, used);
}

static int render_image(const WebPDemuxer *source, int32_t max_width, int32_t max_height,
                        int transform, int output) {
    uint32_t source_w = WebPDemuxGetI(source, WEBP_FF_CANVAS_WIDTH);
    uint32_t source_h = WebPDemuxGetI(source, WEBP_FF_CANVAS_HEIGHT);
    if (!source_w || !source_h) return CARD_INVALID;
    uint64_t source_pixels = (uint64_t)source_w * source_h;
    if (source_pixels > CARD_SOURCE_PIXELS) return CARD_BOUNDS;

    WebPIterator frame;
    if (!WebPDemuxGetFrame(source, 1, &frame)) return CARD_INVALID;
    int result = CARD_INVALID;
    uint8_t *pixels = NULL;
    if (frame_inside(&frame, source_w, source_h)) {
        bool swapped = (transform & SWAP_AXES) != 0;
        uint32_t oriented_w = swapped ? source_h : source_w;
        uint32_t oriented_h = swapped ? source_w : source_h;
        double scale = fmin(1, fmin((double)max_width / oriented_w, (double)max_height / oriented_h));
        scale = fmin(scale, fmin(sqrt((double)CARD_OUTPUT_PIXELS / (double)source_pixels),
                                 (double)CARD_OUTPUT_PIXELS / (double)(source_w > source_h ? source_w : source_h)));
        uint32_t width = (uint32_t)fmax(1, floor(oriented_w * scale));
        uint32_t height = (uint32_t)fmax(1, floor(oriented_h * scale));
        if (width > (uint32_t)max_width || height > (uint32_t)max_height ||
                (uint64_t)width * height > CARD_OUTPUT_PIXELS) {
            WebPDemuxReleaseIterator(&frame);
            return CARD_BOUNDS;
        }
        uint32_t raw_width = swapped ? height : width;
        uint32_t raw_height = swapped ? width : height;
        uint32_t stride = raw_width * 4;
        size_t length = (size_t)stride * raw_height;
        pixels = calloc(length, 1);
        if (!pixels) {
            result = CARD_STORAGE;
        } else {
            CardRect area = fitted_region(&frame, source_w, source_h, raw_width, raw_height);
            uint8_t *first = pixels + (size_t)area.y * stride + area.x * 4;
            result = decode_fragment(&frame, area, first, stride);
            if (result == CARD_OK) {
                if (!convert_profile(source, first, area, stride)) {
                    result = CARD_INVALID;
                } else {
                    uint32_t sizes[4] = {oriented_w, oriented_h, width, height};
                    if (!write_pixels(output, sizes, pixels, transform)) result = CARD_STORAGE;
                }
            }
        }
    }
    free(pixels);
    WebPDemuxReleaseIterator(&frame);
    return result;
}

static int render(int fd, int32_t max_width, int32_t max_height, int transform, int output) {
    if (max_width <= 0 || max_height <= 0) return CARD_BOUNDS;
    if (transform < 0 || transform > (MIRROR_X | MIRROR_Y | SWAP_AXES)) return CARD_INVALID;
    struct stat file;
    if (fstat(fd, &file) != 0 || !S_ISREG(file.st_mode)) return CARD_STORAGE;
    if (file.st_size > CARD_MAX_BYTES) return CARD_BOUNDS;
    if (file.st_size < 12) return CARD_INVALID;
    size_t length = (size_t)file.st_size;
    void *mapping = mmap(NULL, length, PROT_READ, MAP_PRIVATE, fd, 0);
    if (mapping == MAP_FAILED) return CARD_STORAGE;
    WebPData data = {(const uint8_t *)mapping, length};
    WebPDemuxer *source = WebPDemux(&data);
    int result = CARD_INVALID;
    if (source) {
        result = render_image(source, max_width, max_height, transform, output);
        WebPDemuxDelete(source);
    }
    munmap(mapping, length);
    return result;
}

JNIEXPORT jint JNICALL Java_io_github_muxx_ummka_dev_CardWebp_render(
        JNIEnv *env, jclass owner, jint fd, jint max_width, jint max_height, jint transform, jint output) {
    (void)env;
    (void)owner;
#ifdef UMMKA_CARD_WEBP_CHECK
    struct rusage before = {0}, after = {0};
    int connection = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    int socket_error = connection < 0 ? errno : 0;
    if (connection >= 0) close(connection);
    getrusage(RUSAGE_SELF, &before);
    int status = render(fd, max_width, max_height, transform, output);
    getrusage(RUSAGE_SELF, &after);
    __android_log_print(ANDROID_LOG_INFO, "CardWebpCheck",
        "fitted=%dx%d status=%d maxrss_kib=%ld->%ld socket_errno=%d",
        max_width, max_height, status, before.ru_maxrss, after.ru_maxrss, socket_error);
    return status;
#else
    return render(fd, max_width, max_height, transform, output);
#endif
}
