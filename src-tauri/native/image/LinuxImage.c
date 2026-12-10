#define _GNU_SOURCE
#include "LinuxImage.h"
#include "../pdf/Raster.h"
#include "../pdf/LinuxReaderSandbox.h"
#include <endian.h>
#include <limits.h>

#include <stdio.h>
#include <string.h>
#include <sys/stat.h>

static unsigned dimension(const char *arg) {
    char *end;
    long result = strtol(arg, &end, 10);
    if (*end || result <= 0 || result > INT_MAX) _exit(BOUNDS);
    return (unsigned)result;
}

// Average in premultiplied alpha so transparent source colors cannot bleed into a thumbnail.
static void fit(Image *image, unsigned width, unsigned height) {
    if (width == image->width && height == image->height) return;
    // Each destination pixel precedes or overlaps its source rectangle.
    unsigned char *out = image->pixels;
    for (unsigned y = 0; y < height; y++) {
        unsigned top = (unsigned)((uint64_t)y * image->height / height);
        unsigned bottom = (unsigned)((uint64_t)(y + 1) * image->height / height);
        for (unsigned x = 0; x < width; x++) {
            unsigned left = (unsigned)((uint64_t)x * image->width / width);
            unsigned right = (unsigned)((uint64_t)(x + 1) * image->width / width);
            unsigned count = (bottom - top) * (right - left);
            uint64_t sums[4] = {0};
            for (unsigned sy = top; sy < bottom; sy++) {
                const unsigned char *p = image->pixels + ((size_t)sy * image->width + left) * 4;
                for (unsigned sx = left; sx < right; sx++, p += 4) {
                    for (unsigned c = 0; c < 3; c++) sums[c] += (unsigned)p[c] * p[3];
                    sums[3] += p[3];
                }
            }
            for (unsigned c = 0; c < 3; c++)
                out[c] = sums[3] ? (unsigned char)((sums[c] + sums[3]/2) / sums[3]) : 0;
            out[3] = (unsigned char)((sums[3] + count/2) / count);
            out += 4;
        }
    }
}

// Largest whole-pixel axis satisfying the box, source aspect ratio and output area.
// All products fit in 64 bits after the source dimensions have been checked.
static unsigned fitted_axis(unsigned axis, unsigned other, unsigned bound, unsigned other_bound) {
    unsigned high = axis < bound ? axis : bound;
    uint64_t box = (uint64_t)other_bound * axis / other;
    if (box < high) high = (unsigned)box;
    if (high > OUTPUT_PIXELS) high = OUTPUT_PIXELS;
    uint64_t square_limit = (uint64_t)OUTPUT_PIXELS * axis / other;
    unsigned low = 0;
    while (low < high) {
        unsigned mid = low + (high - low + 1) / 2;
        if ((uint64_t)mid * mid <= square_limit) low = mid;
        else high = mid - 1;
    }
    return low ? low : 1;
}

int main(int argc, char **argv) {
    int original = argc == 4 && !strcmp(argv[3], "original");
    if ((!original && argc != 3) || close_range(2, UINT_MAX, 0) != 0) return STORAGE;
    unsigned w = dimension(argv[1]), h = dimension(argv[2]);
    int flags = fcntl(STDIN_FILENO, F_GETFL);
    struct stat status;
    if (flags < 0 || (flags & O_ACCMODE) != O_RDONLY || fstat(STDIN_FILENO, &status) ||
        !S_ISREG(status.st_mode) || lseek(STDIN_FILENO, 0, SEEK_SET) < 0) return STORAGE;
    if (original && status.st_size > 16 * 1024 * 1024) return BOUNDS;
    alarm(15);
    if (setrlimit(RLIMIT_CPU, &(struct rlimit){10, 10}) || restrict_reader()) return STORAGE;
    int probe = open(argv[0], O_RDONLY | O_CLOEXEC);
    if (probe >= 0) {
        close(probe);
        return STORAGE;
    }
    if (errno != EPERM) return STORAGE;
    unsigned char signature[12];
    ssize_t length = pread(STDIN_FILENO, signature, sizeof(signature), 0);
    Image image;
    UmmkaCardImageFormat format;
    int transform = 0;
    if (original && length == 12 && !memcmp(signature, "RIFF", 4) && !memcmp(signature + 8, "WEBP", 4))
        return read_webp((size_t)status.st_size, (int)w, (int)h);
    if (length >= 8 && !memcmp(signature, "\x89PNG\r\n\x1a\n", 8)) {
        image = read_png(original);
        format = UMMKA_CARD_PNG;
    } else if (length >= 2 && signature[0] == 0xff && signature[1] == 0xd8) {
        image = read_jpeg(original ? &transform : NULL);
        format = UMMKA_CARD_JPEG;
    } else if (original && length >= 6 &&
               (!memcmp(signature, "GIF87a", 6) || !memcmp(signature, "GIF89a", 6))) {
        image = read_gif();
        format = UMMKA_CARD_GIF;
    } else return length < 0 ? STORAGE : INVALID;

    int swapped = transform & UMMKA_SWAP_AXES;
    unsigned source_w = swapped ? image.height : image.width;
    unsigned source_h = swapped ? image.width : image.height;
    unsigned width = fitted_axis(source_w, source_h, w, h);
    unsigned height = fitted_axis(source_h, source_w, h, w);
    fit(&image, swapped ? height : width, swapped ? width : height);
    uint32_t header[] = {htole32(width), htole32(height)};
    int ok = original ? ummka_write_card_header(STDOUT_FILENO, source_w, source_h, format, width, height)
                      : ummka_write_raster(STDOUT_FILENO, (uint8_t *)header, sizeof(header));
    ok = ok && ummka_write_oriented_rgba(STDOUT_FILENO, width, height, image.pixels, transform);
    free(image.pixels);
    return ok ? 0 : STORAGE;
}
