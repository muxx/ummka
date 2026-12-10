#include "LinuxImage.h"
#include <png.h>
#include <string.h>

static void png_failure(png_structp png, png_const_charp message) {
    (void)png;
    (void)message;
    _exit(INVALID);
}

static void image_warning(png_structp png, png_const_charp message) {
    // PNG §11.2.3 permits padding after the zlib stream inside the final IDAT.
    // libpng 1.6 exposes warning text, with distinct diagnostics for excess rows and bad CRCs.
    if (strcmp(message, "IDAT: Extra compressed data") == 0) return;
    // libpng recognizes legacy sRGB profiles by fingerprint. This advisory does
    // not change the interpretation of their samples as sRGB.
    if (strcmp(message, "iCCP: known incorrect sRGB profile") == 0) return;
    png_failure(png, message);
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
    png_structp png = png_create_read_struct(PNG_LIBPNG_VER_STRING, NULL, png_failure, image_warning);
    if (!png) _exit(STORAGE);
    png_infop info = png_create_info_struct(png);
    if (!info) _exit(STORAGE);
    png_init_io(png, stdin);
    png_set_benign_errors(png, 1);
    png_set_crc_action(png, PNG_CRC_ERROR_QUIT, PNG_CRC_ERROR_QUIT);
    png_set_user_limits(png, PNG_UINT_31_MAX, PNG_UINT_31_MAX);
    png_read_info(png, info);
    unsigned width = png_get_image_width(png, info), height = png_get_image_height(png, info);
    check_dimensions(width, height);

    int type = png_get_color_type(png, info), depth = png_get_bit_depth(png, info);
    int gray = type == PNG_COLOR_TYPE_GRAY || type == PNG_COLOR_TYPE_GRAY_ALPHA;
    cmsHPROFILE profile = png_profile(png, info, gray);
    int gray_profile = gray && profile;
    int keep_16 = profile && depth == 16;
    cmsUInt32Number input_format = gray_profile ? TYPE_GRAYA_8 : TYPE_RGBA_8;
    if (keep_16) input_format = gray_profile ? TYPE_GRAYA_16 : TYPE_RGBA_16;
    // Retain the 16-bit shadow tones through LittleCMS's final sRGB encoding.
    cmsUInt32Number flags = cmsFLAGS_COPY_ALPHA | (keep_16 ? cmsFLAGS_NOOPTIMIZE : 0u);
    cmsHTRANSFORM transform = profile ? to_srgb(profile, input_format, TYPE_RGBA_8, flags) : NULL;

    if (depth == 16 && !keep_16) png_set_scale_16(png);
#if __BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__
    if (keep_16) png_set_swap(png); // LittleCMS reads host-endian 16-bit samples.
#endif
    if (type == PNG_COLOR_TYPE_PALETTE) png_set_palette_to_rgb(png);
    if (gray && depth < 8) png_set_expand_gray_1_2_4_to_8(png);
    if (gray && !gray_profile) png_set_gray_to_rgb(png);
    if (png_get_valid(png, info, PNG_INFO_tRNS)) png_set_tRNS_to_alpha(png);
    else if (!(type & PNG_COLOR_MASK_ALPHA)) png_set_add_alpha(png, keep_16 ? 65535 : 255, PNG_FILLER_AFTER);
    int passes = png_set_interlace_handling(png);
    png_read_update_info(png, info);
    size_t input_stride = png_get_rowbytes(png, info);
    size_t output_stride = (size_t)width * 4;
    if (input_stride != (size_t)width * (gray_profile ? 2u : 4u) * (keep_16 ? 2u : 1u))
        _exit(INVALID);
    size_t stride = input_stride > output_stride ? input_stride : output_stride;
    unsigned char *pixels = calloc(height, stride);
    if (!pixels) _exit(STORAGE);
    // Keep source precision and row positions across all Adam7 passes.
    for (int pass = 0; pass < passes; pass++)
        for (unsigned y = 0; y < height; y++)
            png_read_row(png, pixels + (size_t)y * stride, NULL);
    // Supplying the info struct also validates chunk types and ordering after IDAT.
    png_read_end(png, info);
    require_eof();
    if (transform) {
        unsigned char *converted = allocate(output_stride);
        for (unsigned y = 0; y < height; y++) {
            cmsDoTransform(transform, pixels + (size_t)y * stride, converted, width);
            memcpy(pixels + (size_t)y * output_stride, converted, output_stride);
        }
        free(converted);
        cmsDeleteTransform(transform);
    }
    // Match the native raster contract for fully transparent pixels.
    for (size_t i = 0; i < (size_t)width * height * 4; i += 4)
        if (!pixels[i + 3]) memset(pixels + i, 0, 3);
    png_destroy_read_struct(&png, &info, NULL);
    return (Image){width, height, pixels};
}
