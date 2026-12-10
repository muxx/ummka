#ifndef UMMKA_LINUX_IMAGE_H
#define UMMKA_LINUX_IMAGE_H
#include "../pdf/Raster.h"
#include <stdint.h>
#include <stdlib.h>
#include <stdio.h>
#include <unistd.h>
#include <lcms2.h>

// One request per process. No bytes are published before the decoder validates the end.
enum { INVALID = 1, BOUNDS = 2, STORAGE = 3, UNSUPPORTED = 4 };
enum { INPUT_PIXELS = 33177600, OUTPUT_PIXELS = 1048576 };

typedef struct {
    unsigned width, height;
    unsigned char *pixels;
} Image;

static inline void check_dimensions(unsigned width, unsigned height) {
    if (!width || !height || (uint64_t)width * height > INPUT_PIXELS) _exit(BOUNDS);
}

static inline void *allocate(size_t size) {
    void *result = malloc(size);
    if (!result) _exit(STORAGE);
    return result;
}

static inline cmsHTRANSFORM to_srgb(cmsHPROFILE source,
                                   cmsUInt32Number input, cmsUInt32Number output,
                                   cmsUInt32Number flags) {
    cmsHPROFILE target = cmsCreate_sRGBProfile();
    if (!source || !target) _exit(INVALID);
    cmsHTRANSFORM transform = cmsCreateTransform(source, input, target, output,
                                                  INTENT_RELATIVE_COLORIMETRIC, flags);
    if (!transform) _exit(INVALID);
    cmsCloseProfile(source);
    cmsCloseProfile(target);
    return transform;
}

static inline void require_eof(void) {
    if (fgetc(stdin) != EOF) _exit(INVALID);
    if (ferror(stdin)) _exit(STORAGE);
}

int exif_orientation(const uint8_t *data, unsigned length);
int read_webp(size_t length, int width, int height);
Image read_gif(void);
Image read_png(void);
int read_frame(size_t size, unsigned w, unsigned h, int original);
int write_frame(Image image, UmmkaCardImageFormat format, int transform,
                unsigned w, unsigned h, int original);
Image read_jpeg(int *orientation_flags);
#endif
