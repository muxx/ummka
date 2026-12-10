#include "Raster.h"
#include "skcms.h"
#include "WebpFrame.h"

#include <jni.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#ifdef UMMKA_CARD_WEBP_CHECK
#include <android/log.h>
#include <sys/resource.h>
#include <sys/socket.h>
#endif

bool ummka_webp_to_srgb(const WebPData *icc, uint8_t *pixels, CardRect area, uint32_t stride) {
    skcms_ICCProfile profile;
    bool ok = skcms_Parse(icc->bytes, icc->size, &profile);
    for (uint32_t y = 0; ok && y < area.height; ++y) {
        uint8_t *row = pixels + (size_t)y * stride;
        ok = skcms_Transform(row, skcms_PixelFormat_RGBA_8888, skcms_AlphaFormat_Unpremul, &profile,
                             row, skcms_PixelFormat_RGBA_8888, skcms_AlphaFormat_Unpremul,
                             skcms_sRGB_profile(), area.width);
    }
    return ok;
}

static int render(int fd, int32_t max_width, int32_t max_height, int transform, int output) {
    if (max_width <= 0 || max_height <= 0) return CARD_BOUNDS;
    if (transform < 0 || transform > (UMMKA_MIRROR_X | UMMKA_MIRROR_Y | UMMKA_SWAP_AXES)) return CARD_INVALID;
    struct stat file;
    if (fstat(fd, &file) != 0 || !S_ISREG(file.st_mode)) return CARD_STORAGE;
    if (file.st_size > CARD_MAX_BYTES) return CARD_BOUNDS;
    if (file.st_size < 12) return CARD_INVALID;
    size_t length = (size_t)file.st_size;
    void *mapping = mmap(NULL, length, PROT_READ, MAP_PRIVATE, fd, 0);
    if (mapping == MAP_FAILED) return CARD_STORAGE;
    WebPData data = {(const uint8_t *)mapping, length};
    WebPDemuxer *source = WebPDemux(&data);
    int result = CARD_INVALID;
    if (source) {
        result = ummka_webp_frame(source, max_width, max_height, transform, output);
        WebPDemuxDelete(source);
    }
    munmap(mapping, length);
    return result;
}

JNIEXPORT jint JNICALL Java_muxx_ummka_CardWebp_render(
        JNIEnv *env, jclass owner, jint fd, jint max_width, jint max_height, jint transform, jint output) {
    (void)env;
    (void)owner;
#ifdef UMMKA_CARD_WEBP_CHECK
    struct rusage before = {0}, after = {0};
    int connection = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    int socket_error = connection < 0 ? errno : 0;
    if (connection >= 0) close(connection);
    getrusage(RUSAGE_SELF, &before);
    int status = render(fd, max_width, max_height, transform, output);
    getrusage(RUSAGE_SELF, &after);
    __android_log_print(ANDROID_LOG_INFO, "CardWebpCheck",
        "fitted=%dx%d status=%d maxrss_kib=%ld->%ld socket_errno=%d",
        max_width, max_height, status, before.ru_maxrss, after.ru_maxrss, socket_error);
    return status;
#else
    return render(fd, max_width, max_height, transform, output);
#endif
}
