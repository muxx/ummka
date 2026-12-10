#ifndef UMMKA_PDFIUM_PAGE_H
#define UMMKA_PDFIUM_PAGE_H

#include <math.h>
#include <string.h>
#include "PdfiumSource.h"
#include "fpdf_searchex.h"
#include "fpdf_text.h"

enum { TEXT_LIMIT = 65536, TEXT_CHUNK = 1024 };

typedef struct {
    float size[2];
    unsigned short *text;
    size_t units;
} UmmkaPdfPage;

static inline const char *ummka_pdf_text(FPDF_TEXTPAGE text, UmmkaPdfPage *result) {
    int count = FPDFText_CountChars(text);
    if (count < 0) return "invalid";
    if (!count) return NULL;
    size_t capacity = (size_t)(count > TEXT_LIMIT ? TEXT_LIMIT : count);
    result->text = malloc(capacity * sizeof(*result->text));
    if (!result->text) return "storage";

    unsigned short buffer[TEXT_CHUNK + 1];
    for (int start = 0; start < count;) {
        // GetText advances an omitted start without shrinking its requested
        // count. Start on a mapped character so adjacent ranges never overlap.
        while (start < count && FPDFText_GetTextIndexFromCharIndex(text, start) < 0) ++start;
        if (start == count) break;
        int take = count - start;
        if (take > TEXT_CHUNK) take = TEXT_CHUNK;
        int written = FPDFText_GetText(text, start, take, buffer);
        if (written <= 0 || written > take + 1) return "invalid";
        size_t length = (size_t)(written - 1); // PDFium includes a terminating NUL.
        if (length > capacity - result->units) return "textLimit";
        memcpy(result->text + result->units, buffer, length * sizeof(*buffer));
        result->units += length;
        start += take;
    }
    return NULL;
}

// On success the caller owns result->text (NULL for an empty page or size query).
static inline const char *ummka_pdf_page(OpenPdf *pdf, int number, int include_text, UmmkaPdfPage *result) {
    *result = (UmmkaPdfPage){0};
    if (number < 1 || number > FPDF_GetPageCount(pdf->doc)) return "page";
    pdf->read_error = 0;
    FPDF_PAGE page = FPDF_LoadPage(pdf->doc, number - 1);
    if (!page) return pdf->read_error ? "storage" : "invalid";

    result->size[0] = FPDF_GetPageWidthF(page);
    result->size[1] = FPDF_GetPageHeightF(page);
    const char *error = NULL;
    if (!isfinite(result->size[0]) || !isfinite(result->size[1]) ||
        result->size[0] <= 0 || result->size[1] <= 0) {
        error = "invalid";
    } else if (include_text) {
        FPDF_TEXTPAGE text = FPDFText_LoadPage(page);
        error = text ? ummka_pdf_text(text, result) : "invalid";
        if (text) FPDFText_ClosePage(text);
    }
    FPDF_ClosePage(page);
    if (pdf->read_error) error = "storage";
    if (error) {
        free(result->text);
        result->text = NULL;
    }
    return error;
}

#endif
