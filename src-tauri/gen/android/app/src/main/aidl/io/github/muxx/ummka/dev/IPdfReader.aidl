package io.github.muxx.ummka.dev;

import android.os.ParcelFileDescriptor;
import io.github.muxx.ummka.dev.IPdfDocument;

import io.github.muxx.ummka.dev.PdfOpenResult;

interface IPdfReader {
    @nullable IPdfDocument open(in ParcelFileDescriptor file, out PdfOpenResult result);
}
