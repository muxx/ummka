// Linked into the fixture's signed XPC service only. Its client proves this exact
// service can still read a transferred descriptor and return the requested page.
#import <Foundation/Foundation.h>
#import <arpa/inet.h>
#import <errno.h>
#import <fcntl.h>
#import <sys/socket.h>
#import <unistd.h>
#include "../../src-tauri/native/pdf/Raster.h"

static BOOL denied(int error) { return error == EACCES || error == EPERM; }

static void verifyClosedOutput(void) {
    int ends[2];
    if (pipe(ends) != 0 || close(ends[0]) != 0) abort();
    const uint8_t pixel[4] = {255, 0, 0, 255};
    int result = ummka_write_raster(ends[1], pixel, sizeof(pixel));
    int reason = errno;
    if (close(ends[1]) != 0 || result || reason != EPIPE) abort();
}

__attribute__((constructor)) static void verifyIsolation(void) {
    verifyClosedOutput();
    int file = open(UMMKA_PDF_CANARY, O_RDONLY);
    if (file >= 0 || !denied(errno)) abort();
    int connection = socket(AF_INET, SOCK_STREAM, 0);
    if (connection < 0) {
        if (!denied(errno)) abort();
        return;
    }
    struct sockaddr_in address = { .sin_len = sizeof(address), .sin_family = AF_INET,
        .sin_port = htons(UMMKA_PDF_PORT), .sin_addr = { htonl(INADDR_LOOPBACK) } };
    if (connect(connection, (struct sockaddr *)&address, sizeof(address)) == 0 || !denied(errno))
        abort();
    close(connection);
}
