#include "LinuxImage.h"
#include <libheif/heif.h>
#include <libavutil/csp.h>
#include <string.h>

static void check(heif_error error) {
    if (error.code == heif_error_Ok) return;
    if (error.subcode == heif_suberror_Security_limit_exceeded) _exit(BOUNDS);
    _exit(INVALID);
}

// The interleaved plane contains source RGB. libheif has already applied
// the YCbCr matrix and range, so only the primaries and transfer remain.
static cmsHPROFILE nclx_profile(heif_color_profile_nclx *tag) {
    enum AVColorTransferCharacteristic trc = (enum AVColorTransferCharacteristic)tag->transfer_characteristics;
    enum AVColorPrimaries prim = (enum AVColorPrimaries)tag->color_primaries;
    if (prim == AVCOL_PRI_UNSPECIFIED) prim = AVCOL_PRI_BT709;
    if (trc == AVCOL_TRC_UNSPECIFIED) trc = AVCOL_TRC_IEC61966_2_1;
    if (prim == AVCOL_PRI_BT709 && trc == AVCOL_TRC_IEC61966_2_1) return NULL;
    const AVColorPrimariesDesc *colors = av_csp_primaries_desc_from_id(prim);
    av_csp_trc_function encode = av_csp_trc_func_from_id(trc);
    if (!colors || !encode) _exit(INVALID);

    // Invert the registered transfer with LittleCMS. FFmpeg's PQ function
    // takes absolute cd/m²; diffuse white in BT.2408 is 203 cd/m².
    float samples[4096];
    double white_level = trc == AVCOL_TRC_SMPTE2084 ? 203.0 : 1.0;
    for (unsigned i = 0; i < 4096; ++i) samples[i] = (float)encode(white_level * i / 4095.0);
    cmsToneCurve *encoded = cmsBuildTabulatedToneCurveFloat(NULL, 4096, samples);
    if (!encoded) _exit(STORAGE);
    cmsToneCurve *linear = cmsReverseToneCurveEx(4096, encoded);
    cmsFreeToneCurve(encoded);
    if (!linear) _exit(INVALID);
    cmsToneCurve *curves[] = {linear, linear, linear};
    cmsCIExyY white = {av_q2d(colors->wp.x), av_q2d(colors->wp.y), 1};
    cmsCIExyYTRIPLE rgb = {{av_q2d(colors->prim.r.x), av_q2d(colors->prim.r.y), 1},
                           {av_q2d(colors->prim.g.x), av_q2d(colors->prim.g.y), 1},
                           {av_q2d(colors->prim.b.x), av_q2d(colors->prim.b.y), 1}};
    cmsHPROFILE profile = cmsCreateRGBProfile(&white, &rgb, curves);
    cmsFreeToneCurve(linear);
    if (!profile) _exit(INVALID);
    return profile;
}

static cmsHTRANSFORM color_transform(heif_image_handle *handle, heif_image *decoded) {
    size_t size = heif_image_get_raw_color_profile_size(decoded);
    if (!size) {
        heif_color_profile_nclx *tag;
        heif_error result = heif_image_handle_get_nclx_color_profile(handle, &tag);
        if (result.code == heif_error_Color_profile_does_not_exist)
            result = heif_image_get_nclx_color_profile(decoded, &tag);
        if (result.code == heif_error_Color_profile_does_not_exist) return NULL;
        check(result);
        cmsHPROFILE profile = nclx_profile(tag);
        heif_nclx_color_profile_free(tag);
        return profile ? to_srgb(profile, TYPE_RGBA_16, TYPE_RGBA_8, cmsFLAGS_COPY_ALPHA | cmsFLAGS_NOOPTIMIZE) : NULL;
    }
    if (size > UINT32_MAX) _exit(INVALID);
    void *profile = allocate(size);
    check(heif_image_get_raw_color_profile(decoded, profile));
    cmsHPROFILE input = cmsOpenProfileFromMem(profile, (cmsUInt32Number)size);
    free(profile);
    if (!input) _exit(INVALID);
    cmsUInt32Number format = cmsGetColorSpace(input) == cmsSigGrayData ? TYPE_GRAYA_16 : TYPE_RGBA_16;
    return to_srgb(input, format, TYPE_RGBA_8, cmsFLAGS_COPY_ALPHA | cmsFLAGS_NOOPTIMIZE);
}

static Image copy_pixels(heif_image *decoded, cmsHTRANSFORM transform) {
    int w = heif_image_get_primary_width(decoded), h = heif_image_get_primary_height(decoded);
    if (w <= 0 || h <= 0) _exit(INVALID);
    check_dimensions((unsigned)w, (unsigned)h);
    size_t stride;
    const uint8_t *plane = heif_image_get_plane_readonly2(decoded, heif_channel_interleaved, &stride);
    size_t row_size = (size_t)w * 4;
    int depth = heif_image_get_bits_per_pixel_range(decoded, heif_channel_interleaved);
    if (depth < 8 || depth > 16) _exit(INVALID);
    unsigned bytes_per_sample = depth > 8 ? 2u : 1u;
    if (!plane || stride < row_size * bytes_per_sample) _exit(INVALID);
    unsigned maximum = (1u << (unsigned)depth) - 1u;
    Image img = {(unsigned)w, (unsigned)h, allocate(row_size * (size_t)h)};
    unsigned channels = transform && cmsGetTransformInputFormat(transform) == TYPE_GRAYA_16 ? 2u : 4u;
    uint16_t *samples = transform ? allocate((size_t)w * channels * sizeof(*samples)) : NULL;
    int premultiplied = heif_image_is_premultiplied_alpha(decoded);
    for (unsigned y = 0; y < img.height; ++y) {
        const uint8_t *input = plane + (size_t)y * stride;
        uint8_t *row = img.pixels + (size_t)y * row_size;
        for (unsigned x = 0; x < img.width; ++x) {
            unsigned pixel[4] = {0};
            for (unsigned c = 0; c < 4; ++c) {
                unsigned v = *input++;
                if (bytes_per_sample == 2) v |= (unsigned)*input++ << 8;
                if (v > maximum) _exit(INVALID);
                pixel[c] = v;
            }
            unsigned alpha = pixel[3];
            if (premultiplied && alpha && alpha < maximum) {
                for (unsigned c = 0; c < 3; ++c) {
                    unsigned v = (pixel[c] * maximum + alpha / 2) / alpha;
                    pixel[c] = v > maximum ? maximum : v;
                }
            }
            if (transform) {
                for (unsigned c = 0; c < channels; ++c) {
                    unsigned v = c == channels - 1 ? alpha : pixel[c];
                    samples[x * channels + c] = (uint16_t)((v * 65535u + maximum / 2) / maximum);
                }
            } else {
                for (unsigned c = 0; c < 4; ++c)
                    row[x * 4 + c] = (uint8_t)((pixel[c] * 255u + maximum / 2) / maximum);
            }
        }
        if (transform) cmsDoTransform(transform, samples, row, img.width);
        for (unsigned x = 0; x < img.width; ++x)
            if (!row[x * 4 + 3]) memset(row + x * 4, 0, 3);
    }
    free(samples);
    return img;
}

static int hevc_still(heif_brand2 brand) {
    return brand == heif_brand2_heic || brand == heif_brand2_heix || brand == heif_brand2_heim ||
           brand == heif_brand2_heis;
}

// The four-byte major brand follows the standard or extended ISO box header.
// libheif validates the complete box and its size when opening the context.
static int still_heif(const uint8_t *bytes, size_t length) {
    if (length < 12 || memcmp(bytes + 4, "ftyp", 4)) return 0;
    size_t header = memcmp(bytes, "\0\0\0\1", 4) == 0 ? 16u : 8u;
    if (length < header + 4) return 0;
    heif_brand2 brand = heif_fourcc_to_brand((const char *)bytes + header);
    if (brand == heif_brand2_mif1) return 1;
    if (brand == heif_brand2_mif3) {
        if (length < header + 8) return 0;
        return hevc_still(heif_fourcc_to_brand((const char *)bytes + header + 4));
    }
    if (brand != heif_brand2_mif2) return hevc_still(brand);
    heif_brand2 *compatible;
    int count;
    if (heif_list_compatible_brands(bytes, (int)length, &compatible, &count).code != heif_error_Ok)
        return 0;
    int accepted = 0;
    for (int i = 0; i < count; ++i) accepted |= hevc_still(compatible[i]);
    heif_free_list_of_compatible_brands(compatible);
    return accepted;
}

int read_frame(size_t length, unsigned w, unsigned h, int original) {
    if (!original) return UNSUPPORTED;
    uint8_t *bytes = allocate(length);
    if (fread(bytes, 1, length, stdin) != length) _exit(ferror(stdin) ? STORAGE : INVALID);
    require_eof();
    if (!still_heif(bytes, length)) _exit(UNSUPPORTED);

    check(heif_init(NULL));
    heif_context *context = heif_context_alloc();
    if (!context) _exit(STORAGE);
    heif_context_get_security_limits(context)->max_image_size_pixels = INPUT_PIXELS;
    check(heif_context_read_from_memory_without_copy(context, bytes, length, NULL));
    heif_image_handle *handle;
    check(heif_context_get_primary_image_handle(context, &handle));
    heif_decoding_options *options = heif_decoding_options_alloc();
    if (!options) _exit(STORAGE);
    options->num_codec_threads = 1;
    options->strict_decoding = 1;
    enum heif_chroma layout = heif_image_handle_get_luma_bits_per_pixel(handle) > 8 ?
        heif_chroma_interleaved_RRGGBBAA_LE : heif_chroma_interleaved_RGBA;
    options->output_image_nclx_profile_passthrough = 1;
    heif_image *decoded;
    check(heif_decode_image(handle, &decoded, heif_colorspace_RGB, layout, options));
    heif_decoding_options_free(options);
    cmsHTRANSFORM transform = color_transform(handle, decoded);
    Image img = copy_pixels(decoded, transform);
    if (transform) cmsDeleteTransform(transform);
    heif_image_release(decoded);
    heif_image_handle_release(handle);
    heif_context_free(context);
    heif_deinit();
    free(bytes);
    return write_frame(img, UMMKA_CARD_HEIF, 0, w, h, original);
}
