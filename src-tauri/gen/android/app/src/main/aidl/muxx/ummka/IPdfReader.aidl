package muxx.ummka;

import android.os.ParcelFileDescriptor;
import muxx.ummka.IPdfDocument;

import muxx.ummka.PdfOpenResult;

interface IPdfReader {
    @nullable String image(in ParcelFileDescriptor file, int width, int height, in ParcelFileDescriptor output, boolean card);
    @nullable IPdfDocument open(in ParcelFileDescriptor file, out PdfOpenResult result);
}
