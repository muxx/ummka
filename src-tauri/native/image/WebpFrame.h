#ifndef UMMKA_WEBP_FRAME_H
#define UMMKA_WEBP_FRAME_H

#include <stdbool.h>
#include <webp/demux.h>

enum {
    CARD_OK = 0,
    CARD_INVALID = 1,
    CARD_STORAGE = 6,
    CARD_BOUNDS = 7,
    CARD_MAX_BYTES = 16 * 1024 * 1024,
    CARD_SOURCE_PIXELS = 33177600,
    CARD_OUTPUT_PIXELS = 1048576
};

typedef struct {
    uint32_t x, y, width, height;
} CardRect;

// The platform color engine converts only the decoded rectangle, preserving straight alpha.
bool ummka_webp_to_srgb(const WebPData *icc, uint8_t *pixels, CardRect area, uint32_t stride);
int ummka_webp_frame(const WebPDemuxer *source, int32_t max_width, int32_t max_height,
                     int transform, int output);

#endif
