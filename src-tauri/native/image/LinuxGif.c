#define _POSIX_C_SOURCE 200809L
#include "LinuxImage.h"
#include <gif_lib.h>
#include <string.h>

static int read_bytes(GifFileType *gif, GifByteType *bytes, int count) {
    (void)gif;
    size_t read = fread(bytes, 1, (size_t)count, stdin);
    if (ferror(stdin)) _exit(STORAGE);
    return (int)read;
}

static void gif_error(int error) {
    _exit(error == D_GIF_ERR_NOT_ENOUGH_MEM ? STORAGE : INVALID);
}

static void read_extension(GifFileType *gif, int *transparent, cmsHTRANSFORM *transform) {
    int kind;
    GifByteType *block;
    if (DGifGetExtension(gif, &kind, &block) == GIF_ERROR) gif_error(gif->Error);
    char *bytes = NULL;
    size_t size = 0;
    FILE *profile = NULL;
    if (kind == APPLICATION_EXT_FUNC_CODE && block && block[0] == 11 &&
        !memcmp(block + 1, "ICCRGBG1012", 11)) {
        if (*transform) _exit(INVALID);
        profile = open_memstream(&bytes, &size);
        if (!profile) _exit(STORAGE);
    } else if (kind == GRAPHICS_EXT_FUNC_CODE) {
        GraphicsControlBlock control;
        if (!block || DGifExtensionToGCB(block[0], block + 1, &control) == GIF_ERROR) _exit(INVALID);
        *transparent = control.TransparentColor;
    } else if (kind == PLAINTEXT_EXT_FUNC_CODE) {
        // A plain-text graphic consumes its own graphics control extension.
        *transparent = NO_TRANSPARENT_COLOR;
    }
    while (block) {
        if (DGifGetExtensionNext(gif, &block) == GIF_ERROR) gif_error(gif->Error);
        if (profile && block && fwrite(block + 1, 1, block[0], profile) != block[0]) _exit(STORAGE);
    }
    if (profile) {
        if (fclose(profile)) _exit(STORAGE);
        // Sub-blocks come from the already bounded original file.
        *transform = to_srgb(cmsOpenProfileFromMem(bytes, (cmsUInt32Number)size), TYPE_RGB_8, TYPE_RGB_8, 0);
        free(bytes);
    }
}

static bool next_frame(GifFileType *gif, int *transparent, cmsHTRANSFORM *transform) {
    for (;;) {
        GifRecordType record;
        if (DGifGetRecordType(gif, &record) == GIF_ERROR) gif_error(gif->Error);
        if (record == TERMINATE_RECORD_TYPE) return false;
        if (record == IMAGE_DESC_RECORD_TYPE) {
            if (DGifGetImageHeader(gif) == GIF_ERROR) gif_error(gif->Error);
            return true;
        }
        if (record != EXTENSION_RECORD_TYPE) _exit(INVALID);
        read_extension(gif, transparent, transform);
    }
}

Image read_gif(void) {
    int error;
    GifFileType *gif = DGifOpen(NULL, read_bytes, &error);
    if (!gif) gif_error(error);
    unsigned width = (unsigned)gif->SWidth, height = (unsigned)gif->SHeight;
    check_dimensions(width, height);
    cmsHTRANSFORM transform = NULL;
    int transparent = NO_TRANSPARENT_COLOR;
    if (!next_frame(gif, &transparent, &transform)) _exit(INVALID);
    GifImageDesc frame = gif->Image;
    if (!frame.Width || !frame.Height || frame.Left + frame.Width > gif->SWidth ||
        frame.Top + frame.Height > gif->SHeight) _exit(INVALID);
    const ColorMapObject *map = frame.ColorMap ? frame.ColorMap : gif->SColorMap;
    if (!map || map->ColorCount < 1 || map->ColorCount > 256) _exit(INVALID);
    int colors = map->ColorCount;
    GifColorType palette[256];
    _Static_assert(sizeof(GifColorType) == 3, "LittleCMS requires packed RGB palette entries");
    memcpy(palette, map->Colors, (size_t)colors * sizeof(*palette));
    GifPixelType *indices = allocate((size_t)frame.Width * (unsigned)frame.Height);
    const int starts[] = {0, 4, 2, 1}, steps[] = {8, 8, 4, 2};
    for (int pass = 0; pass < (frame.Interlace ? 4 : 1); ++pass) {
        int step = frame.Interlace ? steps[pass] : 1;
        for (int y = starts[pass]; y < frame.Height; y += step) {
            GifPixelType *row = indices + (size_t)y * (unsigned)frame.Width;
            if (DGifGetLine(gif, row, frame.Width) == GIF_ERROR) gif_error(gif->Error);
        }
    }

    // The global ICC extension can follow image data. Skip later compressed frames.
    int later_transparency = NO_TRANSPARENT_COLOR;
    while (next_frame(gif, &later_transparency, &transform)) {
        int code_size;
        GifByteType *block;
        if (DGifGetCode(gif, &code_size, &block) == GIF_ERROR) gif_error(gif->Error);
        while (block) {
            if (DGifGetCodeNext(gif, &block) == GIF_ERROR) gif_error(gif->Error);
        }
    }
    if (DGifCloseFile(gif, &error) == GIF_ERROR) gif_error(error);
    if (transform) {
        cmsDoTransform(transform, palette, palette, (cmsUInt32Number)colors);
        cmsDeleteTransform(transform);
    }

    // Keep the canvas outside the first frame transparent, as in the macOS reader.
    uint8_t *pixels = calloc((size_t)width * height, 4);
    if (!pixels) _exit(STORAGE);
    const GifPixelType *index = indices;
    for (int y = 0; y < frame.Height; ++y) {
        uint8_t *out = pixels + ((size_t)(frame.Top + y) * width + (unsigned)frame.Left) * 4;
        for (int x = 0; x < frame.Width; ++x, out += 4, ++index) {
            if (*index == transparent) continue;
            if (*index >= colors) _exit(INVALID);
            memcpy(out, &palette[*index], 3);
            out[3] = 255;
        }
    }
    free(indices);
    return (Image){width, height, pixels};
}
