#define _GNU_SOURCE
#include "LinuxImage.h"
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
static void fit(const Image *image, unsigned width, unsigned height) {
    uint32_t header[] = {htole32(width), htole32(height)};
    if (fwrite(header, sizeof(header), 1, stdout) != 1) _exit(STORAGE);
    if (width == image->width && height == image->height) {
        if (fwrite(image->pixels, (size_t)width * height * 4, 1, stdout) != 1) _exit(STORAGE);
        return;
    }
    unsigned char *row = allocate((size_t)width * 4);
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
                row[4*x+c] = sums[3] ? (unsigned char)((sums[c] + sums[3]/2) / sums[3]) : 0;
            row[4*x+3] = (unsigned char)((sums[3] + count/2) / count);
        }
        if (fwrite(row, (size_t)width * 4, 1, stdout) != 1) _exit(STORAGE);
    }
    free(row);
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
    if (argc != 3 || close_range(2, UINT_MAX, 0) != 0) return STORAGE;
    unsigned w = dimension(argv[1]), h = dimension(argv[2]);
    int flags = fcntl(STDIN_FILENO, F_GETFL);
    struct stat status;
    if (flags < 0 || (flags & O_ACCMODE) != O_RDONLY || fstat(STDIN_FILENO, &status) ||
        !S_ISREG(status.st_mode) || lseek(STDIN_FILENO, 0, SEEK_SET) < 0) return STORAGE;
    alarm(15);
    if (setrlimit(RLIMIT_CPU, &(struct rlimit){10, 10}) || restrict_reader()) return STORAGE;
    int probe = open(argv[0], O_RDONLY | O_CLOEXEC);
    if (probe >= 0) {
        close(probe);
        return STORAGE;
    }
    if (errno != EPERM) return STORAGE;
    unsigned char signature[8];
    ssize_t length = pread(STDIN_FILENO, signature, sizeof(signature), 0);
    Image image;
    if (length == 8 && !memcmp(signature, "\x89PNG\r\n\x1a\n", 8)) image = read_png();
    else if (length >= 2 && signature[0] == 0xff && signature[1] == 0xd8) image = read_jpeg();
    else return length < 0 ? STORAGE : INVALID;
    fit(&image, fitted_axis(image.width, image.height, w, h),
                fitted_axis(image.height, image.width, h, w));
    free(image.pixels);
    return fflush(stdout) == 0 ? 0 : STORAGE;
}
