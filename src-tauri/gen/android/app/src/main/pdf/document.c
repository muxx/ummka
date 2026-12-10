#define _FILE_OFFSET_BITS 64

#include <jni.h>
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "PdfiumPage.h"
#include "Raster.h"

// Invoked only by the isolated service, which serializes access to PDFium.
JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM *vm, void *reserved) {
    (void)vm;
    (void)reserved;
    FPDF_InitLibrary();
    return JNI_VERSION_1_6;
}

JNIEXPORT void JNICALL JNI_OnUnload(JavaVM *vm, void *reserved) {
    (void)vm;
    (void)reserved;
    FPDF_DestroyLibrary();
}

static void fail(JNIEnv *env, const char *reason) {
    jclass error = (*env)->FindClass(env, "muxx/ummka/PdfFailure");
    if (error != NULL) {
        (*env)->ThrowNew(env, error, reason);
    }
}

JNIEXPORT jlong JNICALL Java_muxx_ummka_IsolatedPdf_open(
    JNIEnv *env, jclass type, jint fd, jintArray page_count) {
    (void)type;
    OpenPdf *pdf;
    int count;
    const char *reason = ummka_pdf_open(fd, &pdf, &count);
    if (reason != NULL) {
        fail(env, reason);
        return 0;
    }
    (*env)->SetIntArrayRegion(env, page_count, 0, 1, &count);
    if ((*env)->ExceptionCheck(env)) {
        ummka_pdf_close(pdf);
        return 0;
    }
    return (jlong)(intptr_t)pdf;
}

JNIEXPORT jstring JNICALL Java_muxx_ummka_IsolatedPdf_read(
    JNIEnv *env, jclass type, jlong handle, jint number, jfloatArray dimensions, jboolean include_text) {
    (void)type;
    UmmkaPdfPage page;
    const char *error = ummka_pdf_page((OpenPdf *)(intptr_t)handle, number, include_text, &page);
    if (error) {
        fail(env, error);
        return NULL;
    }
    (*env)->SetFloatArrayRegion(env, dimensions, 0, 2, page.size);
    jstring result = NULL;
    if (include_text && !(*env)->ExceptionCheck(env)) {
        const jchar empty = 0;
        result = (*env)->NewString(env, page.text ? page.text : &empty, (jsize)page.units);
    }
    free(page.text);
    return result;
}

JNIEXPORT void JNICALL Java_muxx_ummka_IsolatedPdf_render(
    JNIEnv *env, jclass type, jlong handle, jint number, jint page_width, jint x, jint y,
    jint width, jint height, jint fd) {
    (void)type;
    OpenPdf *pdf = (OpenPdf *)(intptr_t)handle;
    if (number < 1 || number > FPDF_GetPageCount(pdf->doc)) {
        fail(env, "page");
        return;
    }
    pdf->read_error = 0;
    FPDF_PAGE page = FPDF_LoadPage(pdf->doc, number - 1);
    if (!page) {
        fail(env, pdf->read_error ? "storage" : "invalid");
        return;
    }
    UmmkaPdfRegion region = {page_width, x, y, width, height};
    int page_height = ummka_raster_height(region, FPDF_GetPageWidthF(page), FPDF_GetPageHeightF(page));
    const char *error = NULL;
    FPDF_BITMAP bitmap = NULL;
    if (!page_height) {
        error = "rasterBounds";
    } else {
        bitmap = FPDFBitmap_CreateEx(width, height, FPDFBitmap_BGRA, NULL, 0);
        if (!bitmap || FPDFBitmap_GetStride(bitmap) != width * 4 || !FPDFBitmap_GetBuffer(bitmap)) {
            error = "storage";
        } else {
            FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffffu);
            FPDF_RenderPageBitmap(bitmap, page, -x, -y, page_width, page_height, 0, FPDF_REVERSE_BYTE_ORDER);
            if (pdf->read_error || !ummka_write_raster(fd, FPDFBitmap_GetBuffer(bitmap),
                                                       (size_t)width * (size_t)height * 4)) {
                error = "storage";
            }
        }
    }
    if (bitmap) FPDFBitmap_Destroy(bitmap);
    FPDF_ClosePage(page);
    if (error) fail(env, error);
}

JNIEXPORT void JNICALL Java_muxx_ummka_IsolatedPdf_close(
    JNIEnv *env, jclass type, jlong handle) {
    (void)env;
    (void)type;
    ummka_pdf_close((OpenPdf *)(intptr_t)handle);
}
