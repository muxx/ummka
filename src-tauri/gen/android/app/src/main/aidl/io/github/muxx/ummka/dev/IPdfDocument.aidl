package io.github.muxx.ummka.dev;

import io.github.muxx.ummka.dev.PdfPageResult;

interface IPdfDocument {
    PdfPageResult readPage(int number);
    void close();
}
