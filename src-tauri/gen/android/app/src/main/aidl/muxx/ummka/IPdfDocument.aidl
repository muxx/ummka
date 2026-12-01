package muxx.ummka;

import android.os.ParcelFileDescriptor;
import muxx.ummka.PdfPageResult;

interface IPdfDocument {
    PdfPageResult readPage(int number, boolean includeText);
    @nullable String render(int page, int pageWidth, int x, int y, int width, int height, in ParcelFileDescriptor output);
    void close();
}
