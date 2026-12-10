#ifndef UMMKA_PDFIUM_RASTER_H
#define UMMKA_PDFIUM_RASTER_H

#include "PdfiumSource.h"
#include "Raster.h"

// The caller owns the returned RGBA bitmap on success.
static inline const char *ummka_pdf_raster(OpenPdf *pdf, int number, UmmkaPdfRegion region,
                                          FPDF_BITMAP *result) {
    *result = NULL;
    if (number < 1 || number > FPDF_GetPageCount(pdf->doc)) return "page";
    pdf->read_error = 0;
    FPDF_PAGE page = FPDF_LoadPage(pdf->doc, number - 1);
    if (!page) return pdf->read_error ? "storage" : "invalid";

    int height = ummka_raster_height(region, FPDF_GetPageWidthF(page), FPDF_GetPageHeightF(page));
    const char *error = NULL;
    FPDF_BITMAP bitmap = NULL;
    if (!height) {
        error = "rasterBounds";
    } else {
        bitmap = FPDFBitmap_CreateEx(region.width, region.height, FPDFBitmap_BGRA, NULL, 0);
        if (!bitmap || FPDFBitmap_GetStride(bitmap) != region.width * 4 || !FPDFBitmap_GetBuffer(bitmap)) {
            error = "storage";
        } else {
            FPDFBitmap_FillRect(bitmap, 0, 0, region.width, region.height, 0xffffffffu);
            FPDF_RenderPageBitmap(bitmap, page, -region.x, -region.y, region.page_width, height,
                                  0, FPDF_REVERSE_BYTE_ORDER);
        }
    }
    FPDF_ClosePage(page);
    if (pdf->read_error) error = "storage";
    if (error && bitmap) FPDFBitmap_Destroy(bitmap);
    if (!error) *result = bitmap;
    return error;
}

#endif
