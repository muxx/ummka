#ifndef UMMKA_PDFIUM_SOURCE_H
#define UMMKA_PDFIUM_SOURCE_H

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/stat.h>
#include <unistd.h>

#include "fpdfview.h"

typedef struct {
    int fd;
    int read_error;
    FPDF_FILEACCESS source;
    FPDF_DOCUMENT doc;
} OpenPdf;

static int ummka_pdf_read_block(void *param, unsigned long offset, unsigned char *output,
                      unsigned long length) {
    OpenPdf *pdf = param;
    if (offset > pdf->source.m_FileLen || length > pdf->source.m_FileLen - offset) {
        return 0;
    }
    while (length > 0) {
        size_t chunk = length > (unsigned long)SSIZE_MAX ? (size_t)SSIZE_MAX : (size_t)length;
        ssize_t count = pread(pdf->fd, output, chunk, (off_t)offset);
        if (count < 0 && errno == EINTR) {
            continue;
        }
        if (count <= 0) {
            pdf->read_error = 1;
            return 0;
        }
        offset += (unsigned long)count;
        length -= (unsigned long)count;
        output += (size_t)count;
    }
    return 1;
}

static inline void ummka_pdf_close(OpenPdf *pdf) {
    if (pdf->doc != NULL) {
        FPDF_CloseDocument(pdf->doc);
    }
    if (pdf->fd >= 0) {
        close(pdf->fd);
    }
    free(pdf);
}

static inline const char *ummka_pdf_length(int fd, unsigned long *length) {
    struct stat info;
    if (fstat(fd, &info) != 0 || !S_ISREG(info.st_mode)) {
        return "storage";
    }
    if (info.st_size <= 0) {
        return "invalid";
    }
    if ((uint64_t)info.st_size > (uint64_t)ULONG_MAX) {
        return "size";
    }
    *length = (unsigned long)info.st_size;
    return NULL;
}

// The caller owns fd. A successful document owns a duplicate until close.
static inline const char *ummka_pdf_open_source(int fd, unsigned long length, OpenPdf **document, int *page_count) {
    OpenPdf *pdf = calloc(1, sizeof(*pdf));
    if (pdf == NULL) {
        return "storage";
    }
    pdf->fd = fcntl(fd, F_DUPFD_CLOEXEC, 0);
    if (pdf->fd < 0) {
        free(pdf);
        return "storage";
    }
    pdf->source = (FPDF_FILEACCESS){length, ummka_pdf_read_block, pdf};
    pdf->doc = FPDF_LoadCustomDocument(&pdf->source, NULL);
    if (pdf->doc == NULL) {
        unsigned long code = FPDF_GetLastError();
        const char *reason = pdf->read_error ? "storage" : code == FPDF_ERR_PASSWORD ? "password" : "invalid";
        ummka_pdf_close(pdf);
        return reason;
    }
    int count = FPDF_GetPageCount(pdf->doc);
    if (count <= 0) {
        const char *reason = pdf->read_error ? "storage" : "invalid";
        ummka_pdf_close(pdf);
        return reason;
    }
    *document = pdf;
    *page_count = count;
    return NULL;
}

static inline const char *ummka_pdf_open(int fd, OpenPdf **document, int *page_count) {
    unsigned long length;
    const char *error = ummka_pdf_length(fd, &length);
    return error ? error : ummka_pdf_open_source(fd, length, document, page_count);
}
#endif
