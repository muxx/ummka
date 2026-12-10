#define _GNU_SOURCE
#include "LinuxReaderSandbox.h"
#include <assert.h>
#include <sys/socket.h>

int main(int argc, char **argv) {
    assert(argc == 2);
    int marker = open(argv[1], O_RDONLY);
    assert(marker >= 0);
    assert(close(marker) == 0);
    assert(restrict_reader() == 0);
    assert(open(argv[1], O_RDONLY) == -1 && errno == EPERM);
    assert(socket(AF_INET, SOCK_STREAM, 0) == -1 && errno == EPERM);
    return 0;
}
