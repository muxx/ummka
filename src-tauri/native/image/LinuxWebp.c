#include "LinuxImage.h"
#include "WebpFrame.h"
#include <string.h>

bool ummka_webp_to_srgb(const WebPData *icc, uint8_t *pixels, CardRect area, uint32_t stride) {
    cmsHPROFILE profile = cmsOpenProfileFromMem(icc->bytes, (cmsUInt32Number)icc->size);
    cmsHTRANSFORM transform = to_srgb(profile, TYPE_RGBA_8, TYPE_RGBA_8, cmsFLAGS_COPY_ALPHA);
    for (uint32_t y = 0; y < area.height; y++) {
        uint8_t *row = pixels + (size_t)y * stride;
        cmsDoTransform(transform, row, row, area.width);
    }
    cmsDeleteTransform(transform);
    return true;
}

static int orientation(const WebPDemuxer *source) {
    WebPChunkIterator chunk;
    if (!WebPDemuxGetChunk(source, "EXIF", 1, &chunk)) return 0;
    const uint8_t *bytes = chunk.chunk.bytes;
    unsigned size = (unsigned)chunk.chunk.size; // The whole file fits the original byte limit.
    uint8_t *prefixed = NULL;
    if (size < 6 || memcmp(bytes, "Exif\0\0", 6)) {
        prefixed = allocate(size + 6u);
        memcpy(prefixed, "Exif\0\0", 6);
        memcpy(prefixed + 6, bytes, size);
        bytes = prefixed;
        size += 6;
    }
    int flags = exif_orientation(bytes, size);
    free(prefixed);
    WebPDemuxReleaseChunkIterator(&chunk);
    return flags >= 0 ? flags : 0;
}

int read_webp(size_t length, int width, int height) {
    // The parent supplied a bounded, read-only snapshot of the original.
    uint8_t *bytes = allocate(length);
    if (fread(bytes, 1, length, stdin) != length) _exit(ferror(stdin) ? STORAGE : INVALID);
    require_eof();
    WebPData data = {bytes, length};
    WebPDemuxer *source = WebPDemux(&data);
    int status = CARD_INVALID;
    if (source) {
        status = ummka_webp_frame(source, width, height, orientation(source), STDOUT_FILENO);
        WebPDemuxDelete(source);
    }
    free(bytes);
    switch (status) {
        case CARD_OK: return 0;
        case CARD_BOUNDS: return BOUNDS;
        case CARD_INVALID: return INVALID;
        default: return STORAGE;
    }
}
