// Linked into the fixture's signed XPC service only. Its client proves this exact
// service can still read a transferred descriptor and return the requested page.
#import <Foundation/Foundation.h>
#import <arpa/inet.h>
#import <errno.h>
#import <fcntl.h>
#import <sys/socket.h>
#import <unistd.h>

static BOOL denied(int error) { return error == EACCES || error == EPERM; }

__attribute__((constructor)) static void verifyIsolation(void) {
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
