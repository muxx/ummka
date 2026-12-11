#define _POSIX_C_SOURCE 200809L
#include "LinuxImage.h"
#include <string.h>

int read_frame(size_t size, unsigned w, unsigned h, int original) {
    unsigned char signature[12];
    ssize_t length = pread(STDIN_FILENO, signature, sizeof(signature), 0);
    Image image;
    UmmkaCardImageFormat format;
    int transform = 0;
    if (original && length == 12 && !memcmp(signature, "RIFF", 4) && !memcmp(signature + 8, "WEBP", 4))
        return read_webp(size, (int)w, (int)h);
    if (length >= 8 && !memcmp(signature, "\x89PNG\r\n\x1a\n", 8)) {
        image = read_png();
        format = UMMKA_CARD_PNG;
    } else if (length >= 2 && signature[0] == 0xff && signature[1] == 0xd8) {
        image = read_jpeg(original ? &transform : NULL);
        format = UMMKA_CARD_JPEG;
    } else if (original && length >= 6 &&
               (!memcmp(signature, "GIF87a", 6) || !memcmp(signature, "GIF89a", 6))) {
        image = read_gif();
        format = UMMKA_CARD_GIF;
    } else return length < 0 ? STORAGE : INVALID;

    return write_frame(image, format, transform, w, h, original);
}
