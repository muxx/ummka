#define _GNU_SOURCE
#define _FILE_OFFSET_BITS 64

#include <assert.h>
#include <string.h>

#include "PdfiumSource.h"

// Linker wrappers observe ownership while the real library opens and closes each file.
static FPDF_DOCUMENT active_document;
FPDF_DOCUMENT __real_FPDF_LoadCustomDocument(FPDF_FILEACCESS *source, FPDF_BYTESTRING password);
void __real_FPDF_CloseDocument(FPDF_DOCUMENT document);

FPDF_DOCUMENT __wrap_FPDF_LoadCustomDocument(FPDF_FILEACCESS *source, FPDF_BYTESTRING password) {
    assert(!active_document);
    active_document = __real_FPDF_LoadCustomDocument(source, password);
    return active_document;
}

void __wrap_FPDF_CloseDocument(FPDF_DOCUMENT document) {
    assert(document && document == active_document);
    __real_FPDF_CloseDocument(document);
    active_document = NULL;
}

static void check_failure(int fd, const char *reason) {
    OpenPdf *document = NULL;
    int count = 0;
    // With no concurrent file operations, the reader will acquire this slot.
    int next_fd = fcntl(fd, F_DUPFD_CLOEXEC, 0);
    assert(next_fd >= 0 && close(next_fd) == 0);
    const char *result = ummka_pdf_open(fd, &document, &count);
    assert(result && strcmp(result, reason) == 0);
    assert(document == NULL && count == 0 && !active_document);
    assert(fcntl(fd, F_GETFD) >= 0);
    assert(fcntl(next_fd, F_GETFD) < 0 && errno == EBADF);
}

int main(int argc, char **argv) {
    assert(argc == 2);
    FPDF_InitLibrary();

    // The shell passes the same regular files used by the installed-app tests.
    OpenPdf *document = NULL;
    int count = 0;
    assert(ummka_pdf_open(3, &document, &count) == NULL);
    assert(count == 4 && document != NULL && document->doc == active_document);
    assert(close(3) == 0);
    FPDF_PAGE page = FPDF_LoadPage(document->doc, 0);
    assert(page != NULL);
    assert(FPDF_GetPageWidthF(page) > 0 && FPDF_GetPageHeightF(page) > 0);
    FPDF_ClosePage(page);
    int owned_fd = document->fd;
    ummka_pdf_close(document);
    assert(!active_document);
    assert(fcntl(owned_fd, F_GETFD) < 0 && errno == EBADF);

    check_failure(4, "password");
    check_failure(5, "invalid");
    check_failure(6, "storage"); // An opened directory.
    check_failure(7, "invalid"); // PDFium parsed a nonempty invalid file.
    check_failure(8, "storage"); // PDFium attempted to read a write-only file.
    // Distinguish an opened empty page tree from an unparseable file.
    FPDF_DOCUMENT empty = FPDF_LoadDocument(argv[1], NULL);
    assert(empty && FPDF_GetPageCount(empty) == 0);
    __real_FPDF_CloseDocument(empty);
    int empty_fd = open(argv[1], O_RDONLY | O_CLOEXEC);
    assert(empty_fd >= 0);
    check_failure(empty_fd, "invalid");
    assert(close(empty_fd) == 0);

    FPDF_DestroyLibrary();
    return 0;
}
