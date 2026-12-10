#include "LinuxImage.h"
#include <png.h>
#include <string.h>

static void png_failure(png_structp png, png_const_charp message) {
    (void)png;
    (void)message;
    _exit(INVALID);
}

// A PNG can describe its source color space with an ICC profile, an sRGB tag,
// or a transfer function and primaries. Untagged server images use sRGB.
static cmsHPROFILE png_profile(png_structp png, png_infop info, int gray) {
    png_charp name;
    int compression;
    png_bytep bytes;
    png_uint_32 size;
    if (png_get_iCCP(png, info, &name, &compression, &bytes, &size)) {
        cmsHPROFILE profile = cmsOpenProfileFromMem(bytes, size);
        if (!profile) _exit(INVALID);
        return profile;
    }
    if (png_get_valid(png, info, PNG_INFO_sRGB)) return NULL;
    double gamma;
    cmsCIExyY white = {0.3127, 0.3290, 1};
    cmsCIExyYTRIPLE primaries = {{0.64, 0.33, 1}, {0.30, 0.60, 1}, {0.15, 0.06, 1}};
    int has_gamma = png_get_gAMA(png, info, &gamma) != 0;
    int has_primaries = png_get_cHRM(png, info, &white.x, &white.y,
                                     &primaries.Red.x, &primaries.Red.y,
                                     &primaries.Green.x, &primaries.Green.y,
                                     &primaries.Blue.x, &primaries.Blue.y) != 0;
    if (!has_gamma && !has_primaries) return NULL;
    cmsToneCurve *curve;
    if (has_gamma) {
        if (gamma <= 0) _exit(INVALID);
        curve = cmsBuildGamma(NULL, 1.0 / gamma);
    } else {
        cmsHPROFILE srgb = cmsCreate_sRGBProfile();
        if (!srgb) _exit(STORAGE);
        curve = cmsDupToneCurve(cmsReadTag(srgb, cmsSigRedTRCTag));
        cmsCloseProfile(srgb);
    }
    if (!curve) _exit(STORAGE);
    cmsToneCurve *curves[] = {curve, curve, curve};
    cmsHPROFILE profile = gray ? cmsCreateGrayProfile(&white, curve)
                               : cmsCreateRGBProfile(&white, &primaries, curves);
    cmsFreeToneCurve(curve);
    if (!profile) _exit(INVALID);
    return profile;
}

Image read_png(void) {
    png_structp png = png_create_read_struct(PNG_LIBPNG_VER_STRING, NULL, png_failure, NULL);
    if (!png) _exit(STORAGE);
    png_infop info = png_create_info_struct(png);
    if (!info) _exit(STORAGE);
    png_init_io(png, stdin);
    png_set_crc_action(png, PNG_CRC_ERROR_QUIT, PNG_CRC_ERROR_QUIT);
    png_set_user_limits(png, PNG_UINT_31_MAX, PNG_UINT_31_MAX);
    png_read_info(png, info);
    unsigned width = png_get_image_width(png, info), height = png_get_image_height(png, info);
    check_dimensions(width, height);

    int type = png_get_color_type(png, info), depth = png_get_bit_depth(png, info);
    int gray = type == PNG_COLOR_TYPE_GRAY || type == PNG_COLOR_TYPE_GRAY_ALPHA;
    cmsHPROFILE profile = png_profile(png, info, gray);
    int gray_profile = gray && profile;
    cmsHTRANSFORM transform = profile ? to_srgb(profile, gray_profile ? TYPE_GRAYA_8 : TYPE_RGBA_8,
                                                TYPE_RGBA_8, cmsFLAGS_COPY_ALPHA) : NULL;

    // Header metadata may carry advisory profile warnings. IDAT integrity warnings
    // must reject the entire frame, even when the expected rows have been produced.
    png_set_benign_errors(png, 0);
    png_set_error_fn(png, NULL, png_failure, png_failure);
    if (depth == 16) png_set_scale_16(png);
    if (type == PNG_COLOR_TYPE_PALETTE) png_set_palette_to_rgb(png);
    if (gray && depth < 8) png_set_expand_gray_1_2_4_to_8(png);
    if (gray && !gray_profile) png_set_gray_to_rgb(png);
    if (png_get_valid(png, info, PNG_INFO_tRNS)) png_set_tRNS_to_alpha(png);
    else if (!(type & PNG_COLOR_MASK_ALPHA)) png_set_add_alpha(png, 255, PNG_FILLER_AFTER);
    int passes = png_set_interlace_handling(png);
    png_read_update_info(png, info);
    size_t stride = png_get_rowbytes(png, info);
    if (stride != (size_t)width * (gray_profile ? 2u : 4u)) _exit(INVALID);
    unsigned char *pixels = calloc((size_t)width * height, 4);
    if (!pixels) _exit(STORAGE);
    // Keep each row in place across Adam7 passes. Expand tagged gray rows after decoding.
    for (int pass = 0; pass < passes; pass++)
        for (unsigned y = 0; y < height; y++)
            png_read_row(png, pixels + (size_t)y * width * 4, NULL);
    png_read_end(png, NULL);
    if (transform) {
        unsigned char *gray_row = gray_profile ? allocate(stride) : NULL;
        for (unsigned y = 0; y < height; y++) {
            unsigned char *row = pixels + (size_t)y * width * 4;
            if (gray_profile) memcpy(gray_row, row, stride);
            cmsDoTransform(transform, gray_profile ? gray_row : row, row, width);
        }
        free(gray_row);
        cmsDeleteTransform(transform);
    }
    // Match the native raster contract for fully transparent pixels.
    for (size_t i = 0; i < (size_t)width * height * 4; i += 4)
        if (!pixels[i + 3]) memset(pixels + i, 0, 3);
    png_destroy_read_struct(&png, &info, NULL);
    return (Image){width, height, pixels};
}
