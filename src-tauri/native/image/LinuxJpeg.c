#include "LinuxImage.h"
#include <stdio.h>
#include <jpeglib.h>
#include <libexif/exif-data.h>
#include <string.h>
#include "../pdf/Raster.h"

static void jpeg_failure(j_common_ptr jpeg) {
    (void)jpeg;
    _exit(INVALID);
}

static void jpeg_message(j_common_ptr jpeg, int level) {
    // Includes synthesized EOI and incomplete progressive scans.
    if (level < 0) jpeg_failure(jpeg);
}

static int orientation(jpeg_saved_marker_ptr marker) {
    for (; marker; marker = marker->next) {
        if (marker->marker != JPEG_APP0 + 1 || marker->data_length < 6 ||
            memcmp(marker->data, "Exif\0\0", 6)) continue;
        ExifData *exif = exif_data_new_from_data(marker->data, marker->data_length);
        if (!exif) continue;
        ExifEntry *entry = exif_content_get_entry(exif->ifd[EXIF_IFD_0], EXIF_TAG_ORIENTATION);
        unsigned value = entry && entry->format == EXIF_FORMAT_SHORT && entry->components == 1 &&
                         entry->size == 2 ? exif_get_short(entry->data, exif_data_get_byte_order(exif)) : 0;
        exif_data_unref(exif);
        const int flags[] = {0, UMMKA_MIRROR_X, UMMKA_MIRROR_X | UMMKA_MIRROR_Y, UMMKA_MIRROR_Y,
                             UMMKA_SWAP_AXES, UMMKA_SWAP_AXES | UMMKA_MIRROR_X,
                             UMMKA_SWAP_AXES | UMMKA_MIRROR_X | UMMKA_MIRROR_Y,
                             UMMKA_SWAP_AXES | UMMKA_MIRROR_Y};
        if (value >= 1 && value <= 8) return flags[value - 1];
    }
    return 0;
}

Image read_jpeg(int *orientation_flags) {
    struct jpeg_decompress_struct jpeg;
    struct jpeg_error_mgr errors;
    jpeg.err = jpeg_std_error(&errors);
    errors.error_exit = jpeg_failure;
    errors.emit_message = jpeg_message;
    jpeg_create_decompress(&jpeg);
    if (orientation_flags) jpeg_save_markers(&jpeg, JPEG_APP0 + 1, 0xffff);
    jpeg_save_markers(&jpeg, JPEG_APP0 + 2, 0xffff);
    jpeg_stdio_src(&jpeg, stdin);
    jpeg_read_header(&jpeg, TRUE);
    check_dimensions(jpeg.image_width, jpeg.image_height);
    if (orientation_flags) *orientation_flags = orientation(jpeg.marker_list);
    unsigned char *profile = NULL;
    unsigned size = 0;
    int tagged = jpeg_read_icc_profile(&jpeg, &profile, &size);
    int cmyk = jpeg.jpeg_color_space == JCS_CMYK || jpeg.jpeg_color_space == JCS_YCCK;
    int gray = jpeg.jpeg_color_space == JCS_GRAYSCALE && tagged;
    jpeg.out_color_space = cmyk ? JCS_CMYK : gray ? JCS_GRAYSCALE : JCS_RGB;
    cmsHTRANSFORM transform = tagged ? to_srgb(cmsOpenProfileFromMem(profile, size),
        cmyk ? TYPE_CMYK_8 : gray ? TYPE_GRAY_8 : TYPE_RGB_8, TYPE_RGBA_8, 0) : NULL;
    free(profile);
    jpeg_start_decompress(&jpeg);
    Image image = {jpeg.output_width, jpeg.output_height,
                   allocate((size_t)jpeg.output_width * jpeg.output_height * 4)};
    size_t stride = (size_t)image.width * (unsigned)jpeg.output_components;
    unsigned char *row = allocate(stride);
    while (jpeg.output_scanline < image.height) {
        unsigned char *out = image.pixels + (size_t)jpeg.output_scanline * image.width * 4;
        if (jpeg_read_scanlines(&jpeg, &row, 1) != 1) _exit(INVALID);
        if (cmyk && jpeg.saw_Adobe_marker)
            for (size_t i = 0; i < stride; i++) row[i] = (unsigned char)(255 - row[i]);
        if (transform) cmsDoTransform(transform, row, out, image.width);
        for (unsigned x = 0; x < image.width; x++, out += 4) {
            if (!transform) {
                for (unsigned i = 0; i < 3; i++)
                    out[i] = cmyk ? (unsigned char)((255u - row[4*x+i]) * (255u - row[4*x+3]) / 255u)
                                  : row[3*x+i];
            }
            out[3] = 255;
        }
    }
    jpeg_finish_decompress(&jpeg);
    // Original photos can carry a gain map after the primary SDR image.
    // The rendition contract requires exactly one complete JPEG.
    if (!orientation_flags) {
        if (jpeg.src->bytes_in_buffer != 0) _exit(INVALID);
        require_eof();
    }
    jpeg_destroy_decompress(&jpeg);
    if (transform) cmsDeleteTransform(transform);
    free(row);
    return image;
}
