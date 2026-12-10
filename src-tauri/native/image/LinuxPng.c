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

// Read these small color tags independently of libpng's older profile precedence.
typedef struct {
    const unsigned char *cicp;
    const unsigned char *srgb;
} ColorTags;

static ColorTags color_tags(png_structp png, png_infop info) {
    png_unknown_chunkp chunks;
    int count = png_get_unknown_chunks(png, info, &chunks);
    ColorTags tags = {0};
    for (int i = 0; i < count; i++) {
        const png_unknown_chunk *chunk = &chunks[i];
        if (memcmp(chunk->name, "acTL", 4) == 0) _exit(UNSUPPORTED);
        if (memcmp(chunk->name, "cICP", 4) == 0) {
            if (tags.cicp || chunk->location != PNG_HAVE_IHDR || chunk->size != 4 ||
                chunk->data[2] != 0 || chunk->data[3] > 1) _exit(INVALID);
            tags.cicp = chunk->data;
        } else if (memcmp(chunk->name, "sRGB", 4) == 0) {
            if (tags.srgb || chunk->location != PNG_HAVE_IHDR || chunk->size != 1 ||
                chunk->data[0] > 3) _exit(INVALID);
            tags.srgb = chunk->data;
        }
    }
    return tags;
}

static cmsHPROFILE make_profile(int gray, cmsCIExyY white, cmsCIExyYTRIPLE primaries, double gamma) {
    cmsToneCurve *curve;
    if (gamma != 0.0) {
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

// Select the highest-priority color description the worker can interpret.
static cmsHPROFILE png_profile(png_structp png, png_infop info, int gray) {
    cmsCIExyY white = {0.3127, 0.3290, 1};
    cmsCIExyYTRIPLE primaries = {{0.64, 0.33, 1}, {0.30, 0.60, 1}, {0.15, 0.06, 1}};
    ColorTags tags = color_tags(png, info);
    const unsigned char *tag = tags.cicp;
    if (!tag && tags.srgb && png_get_valid(png, info, PNG_INFO_iCCP)) _exit(INVALID);
    if (tag && tag[3] == 1 && (tag[1] == 13 || tag[1] == 8) &&
        (tag[0] == 1 || tag[0] == 12)) {
        // Full-range BT.709 or Display P3 primaries, with an sRGB or linear curve.
        if (tag[0] == 1 && tag[1] == 13) return NULL;
        if (tag[0] == 12)
            primaries = (cmsCIExyYTRIPLE){{0.68, 0.32, 1}, {0.265, 0.69, 1}, {0.15, 0.06, 1}};
        return make_profile(gray, white, primaries, tag[1] == 8 ? 1.0 : 0.0);
    }
    png_charp name;
    int compression;
    png_bytep bytes;
    png_uint_32 size;
    if (png_get_iCCP(png, info, &name, &compression, &bytes, &size)) {
        cmsHPROFILE profile = cmsOpenProfileFromMem(bytes, size);
        if (!profile) _exit(INVALID);
        return profile;
    }
    if (tags.srgb) return NULL;
    double gamma = 0.0;
    int has_gamma = png_get_gAMA(png, info, &gamma) != 0;
    int has_primaries = png_get_cHRM(png, info, &white.x, &white.y,
                                     &primaries.Red.x, &primaries.Red.y,
                                     &primaries.Green.x, &primaries.Green.y,
                                     &primaries.Blue.x, &primaries.Blue.y) != 0;
    if (!has_gamma && !has_primaries) {
        if (tag) _exit(UNSUPPORTED);
        return NULL;
    }
    return make_profile(gray, white, primaries, has_gamma ? gamma : 0.0);
}

Image read_png(int original) {
    png_structp png = png_create_read_struct(PNG_LIBPNG_VER_STRING, NULL, png_failure, image_warning);
    if (!png) _exit(STORAGE);
    png_infop info = png_create_info_struct(png);
    if (!info) _exit(STORAGE);
    png_init_io(png, stdin);
    png_set_benign_errors(png, 1);
    png_set_crc_action(png, PNG_CRC_ERROR_QUIT, PNG_CRC_ERROR_QUIT);
    png_set_user_limits(png, PNG_UINT_31_MAX, PNG_UINT_31_MAX);
    png_set_keep_unknown_chunks(png, PNG_HANDLE_CHUNK_ALWAYS, (png_const_bytep)"cICP\0sRGB\0acTL", original ? 3 : 2);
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
    (void)color_tags(png, info); // Reject duplicate or late color descriptions.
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
