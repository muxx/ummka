#include "LinuxImage.h"
#include <gif_lib.h>

static int read_bytes(GifFileType *gif, GifByteType *bytes, int count) {
    (void)gif;
    size_t read = fread(bytes, 1, (size_t)count, stdin);
    if (ferror(stdin)) _exit(STORAGE);
    return (int)read;
}

static void gif_error(int error) {
    _exit(error == D_GIF_ERR_NOT_ENOUGH_MEM ? STORAGE : INVALID);
}

static int first_frame(GifFileType *gif) {
    int transparent = NO_TRANSPARENT_COLOR;
    for (;;) {
        GifRecordType record;
        if (DGifGetRecordType(gif, &record) == GIF_ERROR) gif_error(gif->Error);
        if (record == IMAGE_DESC_RECORD_TYPE) {
            if (DGifGetImageDesc(gif) == GIF_ERROR) gif_error(gif->Error);
            return transparent;
        }
        if (record != EXTENSION_RECORD_TYPE) _exit(INVALID);

        int kind;
        GifByteType *block;
        if (DGifGetExtension(gif, &kind, &block) == GIF_ERROR) gif_error(gif->Error);
        if (kind == GRAPHICS_EXT_FUNC_CODE) {
            GraphicsControlBlock control;
            if (!block || DGifExtensionToGCB(block[0], block + 1, &control) == GIF_ERROR) _exit(INVALID);
            transparent = control.TransparentColor;
        } else if (kind == PLAINTEXT_EXT_FUNC_CODE) {
            // A plain-text graphic consumes its own graphics control extension.
            transparent = NO_TRANSPARENT_COLOR;
        }
        while (block) {
            if (DGifGetExtensionNext(gif, &block) == GIF_ERROR) gif_error(gif->Error);
        }
    }
}

Image read_gif(void) {
    int error;
    GifFileType *gif = DGifOpen(NULL, read_bytes, &error);
    if (!gif) gif_error(error);
    unsigned width = (unsigned)gif->SWidth, height = (unsigned)gif->SHeight;
    check_dimensions(width, height);
    int transparent = first_frame(gif);
    GifImageDesc frame = gif->Image;
    if (!frame.Width || !frame.Height || frame.Left + frame.Width > gif->SWidth ||
        frame.Top + frame.Height > gif->SHeight) _exit(INVALID);
    const ColorMapObject *map = frame.ColorMap ? frame.ColorMap : gif->SColorMap;
    if (!map) _exit(INVALID);

    // Keep the canvas outside the first frame transparent, as in the macOS reader.
    uint8_t *pixels = calloc((size_t)width * height, 4);
    if (!pixels) _exit(STORAGE);
    GifPixelType *indices = allocate((size_t)frame.Width);
    const int starts[] = {0, 4, 2, 1}, steps[] = {8, 8, 4, 2};
    for (int pass = 0; pass < (frame.Interlace ? 4 : 1); ++pass) {
        int step = frame.Interlace ? steps[pass] : 1;
        for (int y = starts[pass]; y < frame.Height; y += step) {
            if (DGifGetLine(gif, indices, frame.Width) == GIF_ERROR) gif_error(gif->Error);
            uint8_t *out = pixels + ((size_t)(frame.Top + y) * width + (unsigned)frame.Left) * 4;
            for (int x = 0; x < frame.Width; ++x, out += 4) {
                int index = indices[x];
                if (index == transparent) continue;
                if (index >= map->ColorCount) _exit(INVALID);
                GifColorType color = map->Colors[index];
                out[0] = color.Red;
                out[1] = color.Green;
                out[2] = color.Blue;
                out[3] = 255;
            }
        }
    }
    free(indices);
    if (DGifCloseFile(gif, &error) == GIF_ERROR) gif_error(error);
    return (Image){width, height, pixels};
}
