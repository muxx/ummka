#define _GNU_SOURCE
#define _FILE_OFFSET_BITS 64
#include "PdfiumPage.h"
#include "PdfiumRaster.h"
#include <arpa/inet.h>
#include "LinuxReaderSandbox.h"
#include <string.h>

static int32_t error_code(const char *error) {
    if (!strcmp(error, "invalid")) return -1;
    if (!strcmp(error, "password")) return -2;
    if (!strcmp(error, "size")) return -3;
    if (!strcmp(error, "page")) return -5;
    if (!strcmp(error, "textLimit")) return -6;
    if (!strcmp(error, "rasterBounds")) return -7;
    return -4;
}

// The private socket carries big-endian integers, IEEE floats and UTF-16 units.
static int receive(void *buffer, size_t length) {
    unsigned char *cursor = buffer;
    while (length) {
        ssize_t got = read(STDOUT_FILENO, cursor, length);
        if (got < 0 && errno == EINTR) continue;
        if (got <= 0) return 0;
        cursor += got;
        length -= (size_t)got;
    }
    return 1;
}

static int send_bytes(const void *buffer, size_t length) {
    return ummka_write_raster(STDOUT_FILENO, buffer, length);
}

static int reply_page(OpenPdf *pdf, int include_text) {
    uint32_t number;
    if (!receive(&number, sizeof(number))) return 0;
    UmmkaPdfPage page;
    const char *error = ummka_pdf_page(pdf, (int32_t)ntohl(number), include_text, &page);
    uint32_t status = htonl((uint32_t)(error ? error_code(error) : 0));
    int ok = send_bytes(&status, sizeof(status));
    if (error) return ok;
    uint32_t dimensions[2];
    _Static_assert(sizeof(dimensions) == sizeof(page.size), "32-bit page dimensions");
    memcpy(dimensions, page.size, sizeof(dimensions));
    dimensions[0] = htonl(dimensions[0]);
    dimensions[1] = htonl(dimensions[1]);
    ok = ok && send_bytes(dimensions, sizeof(dimensions));
    if (ok && include_text) {
        uint32_t units = htonl((uint32_t)page.units);
        for (size_t i = 0; i < page.units; ++i) page.text[i] = htons(page.text[i]);
        ok = send_bytes(&units, sizeof(units)) && send_bytes(page.text, page.units * sizeof(*page.text));
    }
    free(page.text);
    return ok;
}

static int reply_raster(OpenPdf *pdf) {
    uint32_t fields[6]; // page number followed by the five region coordinates
    if (!receive(fields, sizeof(fields))) return 0;
    UmmkaPdfRegion region = {(int32_t)ntohl(fields[1]), (int32_t)ntohl(fields[2]), (int32_t)ntohl(fields[3]),
                             (int32_t)ntohl(fields[4]), (int32_t)ntohl(fields[5])};
    FPDF_BITMAP bitmap;
    const char *error = ummka_pdf_raster(pdf, (int32_t)ntohl(fields[0]), region, &bitmap);
    uint32_t status = htonl((uint32_t)(error ? error_code(error) : 0));
    int ok = send_bytes(&status, sizeof(status));
    if (error) return ok;
    ok = ok && send_bytes(FPDFBitmap_GetBuffer(bitmap), (size_t)region.width * (size_t)region.height * 4);
    FPDFBitmap_Destroy(bitmap);
    return ok;
}

int main(int argc, char **argv) {
    // fd 0 is the authorized original. fd 1 is the private parent socket.
    if (close_range(2, UINT_MAX, 0) != 0)
        return 1;
    const int flags = fcntl(STDIN_FILENO, F_GETFL);
    unsigned long length = 0;
    const char *error = flags < 0 || (flags & O_ACCMODE) != O_RDONLY
        ? "storage" : ummka_pdf_length(STDIN_FILENO, &length);
    if (restrict_reader() != 0)
        return 1;

    // Check an ordinary pathname after installing the filter, before decoding.
    // The launcher normally supplies the packaged executable's path as argv[0].
    if (argc != 1) return 1;
    int probe = open(argv[0], O_RDONLY | O_CLOEXEC);
    if (probe >= 0) {
        close(probe);
        return 1;
    }
    if (errno != EPERM)
        return 1;

    // Wait for the parent to start this document before parsing it.
    char request;
    if (!receive(&request, 1) || request != 'O')
        return 1;
    FPDF_InitLibrary();
    OpenPdf *pdf = NULL;
    int pages = 0;
    if (!error)
        error = ummka_pdf_open_source(STDIN_FILENO, length, &pdf, &pages);
    close(STDIN_FILENO);
    uint32_t reply = htonl((uint32_t)(error ? error_code(error) : pages));
    if (!send_bytes(&reply, sizeof(reply)))
        return 1;
    if (pdf) {
        char command;
        while (receive(&command, 1)) {
            if (command == 'R') {
                if (!reply_raster(pdf)) break;
            } else if (command == 'S' || command == 'T') {
                if (!reply_page(pdf, command == 'T')) break;
            } else break;
        }
        ummka_pdf_close(pdf);
    }
    FPDF_DestroyLibrary();
    return 0;
}
