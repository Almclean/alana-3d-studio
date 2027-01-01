// Loaded ONLY by the one-shot child, after Node has initialized its threads
// and pipes, before compiling any model output. No new files, sockets,
// programs, processes or threads. The policy also covers libuv/V8 threads.
#include <errno.h>
#include <fcntl.h>
#include <stddef.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/syscall.h>
#include <unistd.h>
#include <node_api.h>

#if defined(__aarch64__)
#define ARCH AUDIT_ARCH_AARCH64
#elif defined(__x86_64__)
#define ARCH AUDIT_ARCH_X86_64
#else
#error Unsupported architecture
#endif

#define PERMIT(name) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_##name, 0, 1), \
                     BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW)

static struct sock_filter policy[] = {
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, ARCH, 1, 0),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
    PERMIT(read), PERMIT(write), PERMIT(writev), PERMIT(close),
    PERMIT(brk), PERMIT(mmap), PERMIT(mremap), PERMIT(mprotect),
    PERMIT(munmap), PERMIT(madvise), PERMIT(futex), PERMIT(sched_yield),
    PERMIT(clock_gettime), PERMIT(gettimeofday), PERMIT(getrandom),
    PERMIT(getpid), PERMIT(gettid), PERMIT(getrusage),
    PERMIT(rt_sigaction), PERMIT(rt_sigprocmask), PERMIT(rt_sigreturn),
    PERMIT(sigaltstack), PERMIT(exit), PERMIT(exit_group),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
};

static int limit(int resource, rlim_t value) {
    struct rlimit l = {value, value};
    return setrlimit(resource, &l);
}

// Avoid re-entering libuv (which would need event-loop syscalls) on exit.
static napi_value finish(napi_env env, napi_callback_info info) {
    size_t argc = 1, size = 0;
    napi_value value;
    static char buffer[512 * 1024 + 1];
    if (napi_get_cb_info(env, info, &argc, &value, NULL, NULL) != napi_ok ||
        !argc || napi_get_value_string_utf8(env, value, buffer, sizeof(buffer), &size) != napi_ok ||
        !size || size == sizeof(buffer) - 1)
        _exit(65);
    for (size_t sent = 0; sent < size;) {
        ssize_t n = write(STDOUT_FILENO, buffer + sent, size - sent);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) _exit(65);
        sent += n;
    }
    _exit(0);
}

NAPI_MODULE_INIT() {
    napi_value done;
    if (napi_create_function(env, "finish", NAPI_AUTO_LENGTH, finish, NULL, &done) != napi_ok)
        _exit(70);
    struct sock_fprog filter = {sizeof(policy) / sizeof(policy[0]), policy};
    // V8 reserves address space well beyond the actual heap. Also bound
    // external/ArrayBuffer allocations and disable core dumps.
    if (fcntl(STDOUT_FILENO, F_SETFL, 0) < 0 ||
        limit(RLIMIT_CORE, 0) || limit(RLIMIT_CPU, 1) ||
        limit(RLIMIT_AS, 1024UL * 1024 * 1024) ||
        prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) ||
        syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_TSYNC, &filter) != 0)
        _exit(70);
    return done;
}
