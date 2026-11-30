package io.github.muxx.ummka.dev;

import android.os.ParcelFileDescriptor;
import io.github.muxx.ummka.dev.IPdfDocument;

import io.github.muxx.ummka.dev.PdfOpenResult;

interface IPdfReader {
    @nullable String image(in ParcelFileDescriptor file, int width, int height, in ParcelFileDescriptor output, boolean card);
    @nullable IPdfDocument open(in ParcelFileDescriptor file, out PdfOpenResult result);
}
