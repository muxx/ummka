#ifndef UMMKA_PDF_RASTER_H
#define UMMKA_PDF_RASTER_H

#include <errno.h>
#if defined(__APPLE__)
#include <fcntl.h>
#endif
#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <unistd.h>

enum { UMMKA_TILE_EDGE = 1024, UMMKA_PAGE_EDGE = 16777215 };

typedef struct {
    int32_t page_width, x, y, width, height;
} UmmkaPdfRegion;

// Coordinates are physical pixels from the top left of the rotated CropBox.
static inline int32_t ummka_raster_height(UmmkaPdfRegion region, double width, double height) {
    if (!isfinite(width) || !isfinite(height) || width <= 0 || height <= 0 ||
        region.page_width < 1 || region.page_width > UMMKA_PAGE_EDGE ||
        region.width < 1 || region.width > UMMKA_TILE_EDGE ||
        region.height < 1 || region.height > UMMKA_TILE_EDGE ||
        region.x < 0 || region.y < 0 || region.x > region.page_width - region.width) {
        return 0;
    }
    double scaled = (double)region.page_width * height / width;
    if (!isfinite(scaled) || scaled <= 0 || scaled > (double)UMMKA_PAGE_EDGE) return 0;
    int32_t page_height = (int32_t)scaled;
    if (scaled > page_height) ++page_height;
    return region.y <= page_height - region.height ? page_height : 0;
}

static inline int ummka_write_raster(int fd, const uint8_t *bytes, size_t length) {
#if defined(__APPLE__)
    // Let a closed client pipe return EPIPE without terminating the shared reader service.
    if (fcntl(fd, F_SETNOSIGPIPE, 1) < 0) return 0;
#endif
    while (length > 0) {
        ssize_t n = write(fd, bytes, length);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return 0;
        bytes += (size_t)n;
        length -= (size_t)n;
    }
    return 1;
}

// Card frames prefix the normal raster with oriented source size and format.
typedef enum {
    UMMKA_CARD_PNG = 1, UMMKA_CARD_JPEG, UMMKA_CARD_GIF, UMMKA_CARD_WEBP, UMMKA_CARD_AVIF, UMMKA_CARD_HEIF, UMMKA_CARD_BMP, UMMKA_CARD_TIFF
} UmmkaCardImageFormat;

static inline int ummka_write_card_header(int fd, uint32_t source_w, uint32_t source_h,
                                          UmmkaCardImageFormat format, uint32_t w, uint32_t h) {
    const uint32_t parts[] = {source_w, source_h, format, w, h};
    uint8_t header[sizeof(parts)];
    for (size_t i = 0; i < sizeof(parts) / sizeof(parts[0]); ++i) {
        for (uint32_t j = 0; j < 4; ++j) {
            header[i * 4 + j] = (uint8_t)(parts[i] >> (8u * j));
        }
    }
    return ummka_write_raster(fd, header, sizeof(header));
}

enum { UMMKA_MIRROR_X = 1, UMMKA_MIRROR_Y = 2, UMMKA_SWAP_AXES = 4 };

static inline int ummka_write_oriented_rgba(int output, uint32_t width, uint32_t height,
                                            const uint8_t *pixels, int transform) {
    if (!transform) return ummka_write_raster(output, pixels, (size_t)width * height * 4);

    // Keep the native decoder's straight alpha and avoid a second frame allocation.
    int swapped = (transform & UMMKA_SWAP_AXES) != 0;
    uint32_t source_width = swapped ? height : width;
    uint8_t chunk[4096];
    size_t used = 0;
    for (uint32_t y = 0; y < height; ++y) {
        uint32_t fy = (transform & UMMKA_MIRROR_Y) ? height - y - 1 : y;
        for (uint32_t x = 0; x < width; ++x) {
            uint32_t fx = (transform & UMMKA_MIRROR_X) ? width - x - 1 : x;
            uint32_t sx = swapped ? fy : fx;
            uint32_t sy = swapped ? fx : fy;
            memcpy(chunk + used, pixels + ((size_t)sy * source_width + sx) * 4, 4);
            used += 4;
            if (used == sizeof(chunk)) {
                if (!ummka_write_raster(output, chunk, used)) return 0;
                used = 0;
            }
        }
    }
    return used == 0 || ummka_write_raster(output, chunk, used);
}

#endif
