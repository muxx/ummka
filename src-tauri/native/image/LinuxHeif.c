#include "LinuxImage.h"
#include <libheif/heif.h>
#include <string.h>

static void check(heif_error error) {
    if (error.code == heif_error_Ok) return;
    if (error.subcode == heif_suberror_Security_limit_exceeded) _exit(BOUNDS);
    _exit(INVALID);
}

static cmsHTRANSFORM color_transform(heif_image_handle *handle, size_t size) {
    if (!size) return NULL;
    if (size > UINT32_MAX) _exit(INVALID);
    void *profile = allocate(size);
    check(heif_image_handle_get_raw_color_profile(handle, profile));
    cmsHPROFILE input = cmsOpenProfileFromMem(profile, (cmsUInt32Number)size);
    free(profile);
    return to_srgb(input, TYPE_RGBA_8, TYPE_RGBA_8, cmsFLAGS_COPY_ALPHA);
}

static Image copy_pixels(heif_image *decoded, cmsHTRANSFORM transform) {
    int w = heif_image_get_primary_width(decoded), h = heif_image_get_primary_height(decoded);
    if (w <= 0 || h <= 0) _exit(INVALID);
    check_dimensions((unsigned)w, (unsigned)h);
    size_t stride;
    const uint8_t *plane = heif_image_get_plane_readonly2(decoded, heif_channel_interleaved, &stride);
    size_t row_size = (size_t)w * 4;
    if (!plane || stride < row_size) _exit(INVALID);
    Image img = {(unsigned)w, (unsigned)h, allocate(row_size * (size_t)h)};
    int premultiplied = heif_image_is_premultiplied_alpha(decoded);
    for (unsigned y = 0; y < img.height; ++y) {
        uint8_t *row = img.pixels + y * row_size;
        memcpy(row, plane + y * stride, row_size);
        for (size_t x = 0; x < row_size; x += 4) {
            unsigned alpha = row[x + 3];
            if (!alpha) memset(row + x, 0, 3);
            else if (premultiplied && alpha < 255) {
                for (unsigned c = 0; c < 3; ++c) {
                    unsigned value = (row[x + c] * 255U + alpha / 2) / alpha;
                    row[x + c] = (uint8_t)(value > 255 ? 255 : value);
                }
            }
        }
        if (transform) cmsDoTransform(transform, row, row, img.width);
    }
    return img;
}

int read_frame(size_t length, unsigned w, unsigned h, int original) {
    if (!original) return UNSUPPORTED;
    uint8_t *bytes = allocate(length);
    if (fread(bytes, 1, length, stdin) != length) _exit(ferror(stdin) ? STORAGE : INVALID);
    require_eof();
    const char *mime = heif_get_file_mime_type(bytes, (int)length);
    if (strcmp(mime, "image/heic") && strcmp(mime, "image/heif")) _exit(UNSUPPORTED);

    check(heif_init(NULL));
    heif_context *context = heif_context_alloc();
    if (!context) _exit(STORAGE);
    heif_context_get_security_limits(context)->max_image_size_pixels = INPUT_PIXELS;
    check(heif_context_read_from_memory_without_copy(context, bytes, length, NULL));
    heif_image_handle *handle;
    check(heif_context_get_primary_image_handle(context, &handle));
    size_t profile_size = heif_image_handle_get_raw_color_profile_size(handle);
    heif_decoding_options *options = heif_decoding_options_alloc();
    if (!options) _exit(STORAGE);
    options->num_codec_threads = 1;
    options->strict_decoding = 1;
    options->convert_hdr_to_8bit = 1;
    // Keep source color values for the ICC transform. Otherwise request sRGB from libheif.
    options->output_image_nclx_profile_passthrough = profile_size != 0;
    heif_image *decoded;
    check(heif_decode_image(handle, &decoded, heif_colorspace_RGB, heif_chroma_interleaved_RGBA, options));
    heif_decoding_options_free(options);
    cmsHTRANSFORM transform = color_transform(handle, profile_size);
    Image img = copy_pixels(decoded, transform);
    if (transform) cmsDeleteTransform(transform);
    heif_image_release(decoded);
    heif_image_handle_release(handle);
    heif_context_free(context);
    heif_deinit();
    free(bytes);
    return write_frame(img, UMMKA_CARD_HEIF, 0, w, h, original);
}
