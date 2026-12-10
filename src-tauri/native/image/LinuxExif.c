#include "LinuxImage.h"
#include "../pdf/Raster.h"
#include <libexif/exif-data.h>

// libexif expects the Exif identifier before the TIFF payload.
int exif_orientation(const uint8_t *data, unsigned length) {
    ExifData *exif = exif_data_new_from_data(data, length);
    if (!exif) return -1;
    ExifEntry *entry = exif_content_get_entry(exif->ifd[EXIF_IFD_0], EXIF_TAG_ORIENTATION);
    unsigned value = entry && entry->format == EXIF_FORMAT_SHORT && entry->components == 1 &&
                     entry->size == 2 ? exif_get_short(entry->data, exif_data_get_byte_order(exif)) : 0;
    exif_data_unref(exif);
    const int flags[] = {0, UMMKA_MIRROR_X, UMMKA_MIRROR_X | UMMKA_MIRROR_Y, UMMKA_MIRROR_Y,
                         UMMKA_SWAP_AXES, UMMKA_SWAP_AXES | UMMKA_MIRROR_X,
                         UMMKA_SWAP_AXES | UMMKA_MIRROR_X | UMMKA_MIRROR_Y,
                         UMMKA_SWAP_AXES | UMMKA_MIRROR_Y};
    if (value >= 1 && value <= 8) return flags[value - 1];
    return -1;
}
