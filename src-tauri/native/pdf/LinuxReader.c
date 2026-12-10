#define _GNU_SOURCE
#define _FILE_OFFSET_BITS 64
#include "PdfiumSource.h"
#include <arpa/inet.h>
#include "LinuxReaderSandbox.h"
#include <string.h>

static int32_t error_code(const char *error) {
    if (!strcmp(error, "invalid")) return -1;
    if (!strcmp(error, "password")) return -2;
    if (!strcmp(error, "size")) return -3;
    return -4;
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
    if (argc != 1 || open(argv[0], O_RDONLY | O_CLOEXEC) != -1 || errno != EPERM)
        return 1;

    // Wait for the parent to start this document before parsing it.
    char request;
    if (read(STDOUT_FILENO, &request, 1) != 1 || request != 'O')
        return 1;
    FPDF_InitLibrary();
    OpenPdf *pdf = NULL;
    int pages = 0;
    if (!error)
        error = ummka_pdf_open_source(STDIN_FILENO, length, &pdf, &pages);
    close(STDIN_FILENO);
    uint32_t reply = htonl((uint32_t)(error ? error_code(error) : pages));
    if (write(STDOUT_FILENO, &reply, sizeof(reply)) != (ssize_t)sizeof(reply))
        return 1;
    if (pdf) {
        char command;
        // The only operation following open in this protocol is close (EOF).
        while (read(STDOUT_FILENO, &command, 1) < 0 && errno == EINTR) {}
        ummka_pdf_close(pdf);
    }
    FPDF_DestroyLibrary();
    return 0;
}
