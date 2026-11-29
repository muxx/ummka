package io.github.muxx.ummka.dev;

import android.os.ParcelFileDescriptor;
import io.github.muxx.ummka.dev.PdfPageResult;

interface IPdfDocument {
    PdfPageResult readPage(int number, boolean includeText);
    @nullable String render(int page, int pageWidth, int x, int y, int width, int height, in ParcelFileDescriptor output);
    void close();
}
