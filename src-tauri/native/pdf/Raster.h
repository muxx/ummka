#ifndef UMMKA_PDF_RASTER_H
#define UMMKA_PDF_RASTER_H

#include <errno.h>
#if defined(__APPLE__)
#include <fcntl.h>
#endif
#include <math.h>
#include <stddef.h>
#include <stdint.h>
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
#endif
