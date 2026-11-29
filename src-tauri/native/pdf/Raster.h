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
#endif
