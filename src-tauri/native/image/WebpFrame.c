#include "WebpFrame.h"
#include "../pdf/Raster.h"
#include <stdlib.h>
#include <webp/decode.h>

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
    bool ok = ummka_webp_to_srgb(&chunk.chunk, pixels, area, stride);
    WebPDemuxReleaseChunkIterator(&chunk);
    return ok;
}

int ummka_webp_frame(const WebPDemuxer *source, int32_t max_width, int32_t max_height,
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
        bool swapped = (transform & UMMKA_SWAP_AXES) != 0;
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
                    if (!ummka_write_card_header(output, oriented_w, oriented_h, UMMKA_CARD_WEBP, width, height) ||
                        !ummka_write_oriented_rgba(output, width, height, pixels, transform)) result = CARD_STORAGE;
                }
            }
        }
    }
    free(pixels);
    WebPDemuxReleaseIterator(&frame);
    return result;
}
