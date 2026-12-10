#ifndef UMMKA_LINUX_READER_SANDBOX_H
#define UMMKA_LINUX_READER_SANDBOX_H

#include <errno.h>
#include <fcntl.h>
#include <seccomp.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <unistd.h>

static int restrict_reader(void) {
    if (prctl(PR_SET_NO_NEW_PRIVS, 1L, 0L, 0L, 0L) ||
        prctl(PR_SET_DUMPABLE, 0L, 0L, 0L, 0L) ||
        setrlimit(RLIMIT_CORE, &(struct rlimit){0, 0}) ||
        setrlimit(RLIMIT_CPU, &(struct rlimit){10, 10}) ||
        setrlimit(RLIMIT_AS, &(struct rlimit){512ULL << 20, 512ULL << 20}))
        return -1;

    scmp_filter_ctx filter = seccomp_init(SCMP_ACT_ERRNO(EPERM));
    if (!filter)
        return -1;
    const int allowed[] = {
        SCMP_SYS(read), SCMP_SYS(write), SCMP_SYS(pread64), SCMP_SYS(close),
        SCMP_SYS(brk), SCMP_SYS(mmap), SCMP_SYS(mprotect), SCMP_SYS(madvise),
        SCMP_SYS(mremap), SCMP_SYS(munmap), SCMP_SYS(futex), SCMP_SYS(clock_gettime),
        SCMP_SYS(gettimeofday), SCMP_SYS(getpid), SCMP_SYS(gettid), SCMP_SYS(getrandom),
        SCMP_SYS(rt_sigaction), SCMP_SYS(rt_sigprocmask), SCMP_SYS(rt_sigreturn),
        SCMP_SYS(sigaltstack), SCMP_SYS(exit), SCMP_SYS(exit_group)
    };
    int result = seccomp_rule_add(filter, SCMP_ACT_ALLOW, SCMP_SYS(fcntl), 2,
                                  SCMP_A0(SCMP_CMP_EQ, STDIN_FILENO),
                                  SCMP_A1(SCMP_CMP_EQ, F_DUPFD_CLOEXEC));
    for (size_t i = 0; result == 0 && i < sizeof(allowed) / sizeof(*allowed); ++i)
        result = seccomp_rule_add(filter, SCMP_ACT_ALLOW, allowed[i], 0);
    if (result == 0)
        result = seccomp_load(filter);
    seccomp_release(filter);
    return result;
}

#endif
