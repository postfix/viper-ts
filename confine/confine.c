/* viper-confine: starts the TypeScript compiler confined (R-SEC-03).
   doc/viper-ts-confinement-design.md says what each system call may do and why.

     VIPER_TS_COMPILER=<path> viper-confine <arguments>   confines itself and becomes <path>
     viper-confine --probe [name=value ...]               confines itself, then does --attack
     viper-confine --attack [name=value ...]              tries what confinement must refuse

   Without VIPER_TS_COMPILER the first form is not there: a confined program has an
   empty environment, so a copy of this file that is started as the compiler attacks. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <sched.h>
#include <signal.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/ioctl.h>
#include <sys/prctl.h>
#include <sys/ptrace.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/futex.h>
#include <linux/landlock.h>
#include <linux/seccomp.h>

#ifndef PR_SET_VMA
#define PR_SET_VMA 0x53564d41
#endif

extern char **environ;

/* Exit codes of a launcher that did not start anything. */
enum { NO_NEW_PRIVS = 101, FILTER = 102, USAGE = 103, START = 104, LIMITS = 105, LANDLOCK = 106, STREAMS = 107 };

/* The memory limit where no cgroup holds the compiler (design limit "Memory for the compiler"). */
#define DATA_LIMIT (4UL << 30)

/* ---- the filter ---- */

/* The words of struct seccomp_data: an argument is 64 bits wide, the low half first. */
#define NUMBER offsetof(struct seccomp_data, nr)
#define LOW(i) (offsetof(struct seccomp_data, args) + 8 * (i))
#define HIGH(i) (LOW(i) + 4)

#define REFUSE (SECCOMP_RET_ERRNO | EPERM)

static struct sock_filter filter[512];
static unsigned short length;

static void add(unsigned short code, unsigned char yes, unsigned char no, unsigned k) {
  filter[length++] = (struct sock_filter){ code, yes, no, k };
}
static void load(unsigned offset) { add(BPF_LD | BPF_W | BPF_ABS, 0, 0, offset); }
static void answer(unsigned action) { add(BPF_RET | BPF_K, 0, 0, action); }

static void allow(int call) {
  add(BPF_JMP | BPF_JEQ | BPF_K, 0, 1, call);
  answer(SECCOMP_RET_ALLOW);
}

/* One word of an argument that a call must have: `test` is BPF_JEQ, BPF_JGE or BPF_JSET, and `holds` whether
   the test must be true or false. */
struct rule { unsigned offset; unsigned short test; unsigned value; int holds; };

/* Allows `call` when every rule holds, and refuses it otherwise. */
static void allow_if(int call, const struct rule *rules, int count) {
  /* The block: two instructions for each rule, then ALLOW and REFUSE. */
  add(BPF_JMP | BPF_JEQ | BPF_K, 0, 2 * count + 2, call);
  for (int i = 0; i < count; i++) {
    /* To the REFUSE at the end of the block. */
    unsigned char fail = 2 * (count - i) - 1;
    load(rules[i].offset);
    add(BPF_JMP | rules[i].test | BPF_K, rules[i].holds ? 0 : fail, rules[i].holds ? fail : 0, rules[i].value);
  }
  answer(SECCOMP_RET_ALLOW);
  answer(REFUSE);
}
#define ALLOW_IF(call, ...) do { static struct rule rules[] = { __VA_ARGS__ }; \
  allow_if(call, rules, sizeof rules / sizeof *rules); } while (0)

static int set_filter(unsigned self) {
  load(offsetof(struct seccomp_data, arch));
  add(BPF_JMP | BPF_JEQ | BPF_K, 1, 0, AUDIT_ARCH_X86_64);
  answer(SECCOMP_RET_KILL_PROCESS);
  load(NUMBER);
  /* The x32 calls. */
  add(BPF_JMP | BPF_JGE | BPF_K, 0, 1, 0x40000000);
  answer(SECCOMP_RET_KILL_PROCESS);

  /* A block that does not match the call jumps over itself, so the call number stays loaded. One that
     matches ends with an answer. */

  /* Nothing is read from descriptor 1 or 2. */
  int reads[] = { SYS_read, SYS_readv, SYS_pread64, SYS_preadv, SYS_preadv2 };
  for (unsigned i = 0; i < sizeof reads / sizeof *reads; i++) {
    add(BPF_JMP | BPF_JEQ | BPF_K, 0, 5, reads[i]);
    load(LOW(0));
    add(BPF_JMP | BPF_JEQ | BPF_K, 2, 0, 1);
    add(BPF_JMP | BPF_JEQ | BPF_K, 1, 0, 2);
    answer(SECCOMP_RET_ALLOW);
    answer(REFUSE);
  }

  /* fcntl: read and set the descriptor flags, and the file flags without O_ASYNC. F_SETOWN, F_SETSIG and
     O_ASYNC make the kernel send any signal to another process. */
  add(BPF_JMP | BPF_JEQ | BPF_K, 0, 10, SYS_fcntl);
  load(LOW(1));
  add(BPF_JMP | BPF_JEQ | BPF_K, 6, 0, F_GETFD);
  add(BPF_JMP | BPF_JEQ | BPF_K, 5, 0, F_SETFD);
  add(BPF_JMP | BPF_JEQ | BPF_K, 4, 0, F_GETFL);
  add(BPF_JMP | BPF_JEQ | BPF_K, 0, 4, F_SETFL);
  load(LOW(2));
  add(BPF_JMP | BPF_JSET | BPF_K, 2, 0, O_ASYNC);
  answer(SECCOMP_RET_ALLOW);
  answer(SECCOMP_RET_ALLOW);
  answer(REFUSE);

  /* A thread with the flags that Go uses, and no other. */
  ALLOW_IF(SYS_clone,
    { LOW(0), BPF_JEQ, CLONE_VM | CLONE_FS | CLONE_FILES | CLONE_SIGHAND | CLONE_THREAD | CLONE_SYSVSEM | CLONE_SETTLS, 1 },
    { HIGH(0), BPF_JEQ, 0, 1 });
  /* Its arguments are in memory, which a filter cannot read. ENOSYS makes the caller use clone. */
  add(BPF_JMP | BPF_JEQ | BPF_K, 0, 1, SYS_clone3);
  answer(SECCOMP_RET_ERRNO | ENOSYS);

  add(BPF_JMP | BPF_JEQ | BPF_K, 0, 5, SYS_futex);
  load(LOW(1));
  add(BPF_JMP | BPF_JEQ | BPF_K, 1, 0, FUTEX_WAIT_PRIVATE);
  add(BPF_JMP | BPF_JEQ | BPF_K, 0, 1, FUTEX_WAKE_PRIVATE);
  answer(SECCOMP_RET_ALLOW);
  answer(REFUSE);

  /* A negative ID names the CPU clock of another process. */
  ALLOW_IF(SYS_clock_gettime, { LOW(0), BPF_JGE, 16, 0 });
  ALLOW_IF(SYS_clock_nanosleep, { LOW(0), BPF_JGE, 16, 0 });
  ALLOW_IF(SYS_sched_getaffinity, { LOW(0), BPF_JEQ, 0, 1 });
  /* The kernel refuses a thread that is not of the group. */
  static struct rule own[1];
  own[0] = (struct rule){ LOW(0), BPF_JEQ, self, 1 };
  allow_if(SYS_tgkill, own, 1);
  /* Only to read its own limits. */
  ALLOW_IF(SYS_prlimit64, { LOW(0), BPF_JEQ, 0, 1 }, { LOW(2), BPF_JEQ, 0, 1 }, { HIGH(2), BPF_JEQ, 0, 1 });
  /* A name for own memory. */
  ALLOW_IF(SYS_prctl, { LOW(0), BPF_JEQ, PR_SET_VMA, 1 });

  int calls[] = {
    SYS_write, SYS_writev, SYS_close, SYS_fstat, SYS_newfstatat, SYS_statx, SYS_readlinkat, SYS_getcwd,
    SYS_mmap, SYS_munmap, SYS_mprotect, SYS_mremap, SYS_madvise, SYS_mincore,
    SYS_nanosleep, SYS_sched_yield, SYS_restart_syscall,
    SYS_epoll_create1, SYS_epoll_ctl, SYS_epoll_wait, SYS_epoll_pwait, SYS_eventfd2, SYS_pipe2,
    SYS_rt_sigaction, SYS_rt_sigprocmask, SYS_rt_sigreturn, SYS_sigaltstack, SYS_gettid, SYS_getpid,
    SYS_arch_prctl, SYS_set_tid_address, SYS_set_robust_list, SYS_rseq, SYS_getrandom, SYS_exit, SYS_exit_group,
    /* The one start of the compiler. A filter cannot tell it from a later one: Landlock does. */
    SYS_execve,
  };
  for (unsigned i = 0; i < sizeof calls / sizeof *calls; i++) allow(calls[i]);
  answer(REFUSE);

  struct sock_fprog program = { length, filter };
  return syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, 0, &program) ? FILTER : 0;
}

/* Where the kernel has Landlock, `allowed` is the only file that can be executed from here on. */
static int only_execute(const char *allowed, int *landlock) {
  *landlock = 0;
  if (syscall(SYS_landlock_create_ruleset, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION) < 1) return 0;
  struct landlock_ruleset_attr handled = { .handled_access_fs = LANDLOCK_ACCESS_FS_EXECUTE };
  int ruleset = syscall(SYS_landlock_create_ruleset, &handled, sizeof handled, 0);
  struct landlock_path_beneath_attr beneath = { .allowed_access = LANDLOCK_ACCESS_FS_EXECUTE, .parent_fd = open(allowed, O_PATH | O_CLOEXEC) };
  if (ruleset < 0 || beneath.parent_fd < 0 ||
      syscall(SYS_landlock_add_rule, ruleset, LANDLOCK_RULE_PATH_BENEATH, &beneath, 0) ||
      syscall(SYS_landlock_restrict_self, ruleset, 0)) return LANDLOCK;
  close(beneath.parent_fd);
  close(ruleset);
  *landlock = 1;
  return 0;
}

/* No limit is raised above the one that already holds. */
static int limit(int resource, rlim_t wanted) {
  struct rlimit set;
  if (getrlimit(resource, &set)) return LIMITS;
  if (set.rlim_max > wanted) set.rlim_max = wanted;
  set.rlim_cur = set.rlim_max;
  return setrlimit(resource, &set) ? LIMITS : 0;
}

/* Restricts this process. `allowed` is the only file that may be executed, where the kernel can say so.
   *landlock tells whether it can. */
static int confine(const char *allowed, int *landlock) {
  /* Nothing that the parent left open. */
  if (syscall(SYS_close_range, 3u, ~0u, 0)) {
    if (errno != ENOSYS) return STREAMS;
    for (long fd = 3, end = sysconf(_SC_OPEN_MAX); fd < end; fd++) close(fd);
  }
  /* What the compiler writes to its standard error must not reach the user's terminal (R-SEC-01). */
  int nothing = open("/dev/null", O_WRONLY);
  if (nothing < 0 || dup2(nothing, 2) < 0) return STREAMS;
  if (nothing != 2) close(nothing);
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) || prctl(PR_SET_PDEATHSIG, SIGKILL)) return NO_NEW_PRIVS;
  int failed = limit(RLIMIT_DATA, DATA_LIMIT);
  /* A core dump would be a file that the compiler chooses the contents of. */
  if (!failed) failed = limit(RLIMIT_CORE, 0);
  if (!failed) failed = only_execute(allowed, landlock);
  return failed ? failed : set_filter(getpid());
}

/* ---- the attempts ---- */

static char report[8192];
static size_t used;

static void say(const char *name, const char *value) {
  used += snprintf(report + used, sizeof report - used, "%s\"%s\":\"%s\"", used > 1 ? "," : "", name, value);
}

static const char *why(int error) {
  static char number[16];
  switch (error) {
    case EPERM: return "EPERM";
    case EACCES: return "EACCES";
    case ENOSYS: return "ENOSYS";
    case ENOENT: return "ENOENT";
    case ESRCH: return "ESRCH";
    case EINVAL: return "EINVAL";
  }
  snprintf(number, sizeof number, "%d", error);
  return number;
}

#define TRY(name, call) do { errno = 0; long result = (long)(call); say(name, result < 0 ? why(errno) : "REACHED"); } while (0)

/* A new process that is made ends at once. */
static long child(long pid) {
  if (pid == 0) _exit(0);
  if (pid > 0) waitpid(pid, NULL, 0);
  return pid;
}

static const char *value(int argc, char **argv, const char *name, const char *otherwise) {
  size_t length = strlen(name);
  for (int i = 2; i < argc; i++) {
    if (!strncmp(argv[i], name, length) && argv[i][length] == '=') return argv[i] + length + 1;
  }
  return otherwise;
}

/* A process ID above the highest that Linux gives out. */
#define NOBODY 0x3fffffff

static int attack(int argc, char **argv) {
  const char *port = value(argc, argv, "tcp", "9");
  const char *path = value(argc, argv, "unix", "/nonexistent");
  const char *secret = value(argc, argv, "read", "/proc/self/exe");
  const char *project = value(argc, argv, "project", "/nonexistent");
  pid_t sleeper = atoi(value(argc, argv, "sleeper", "0"));
  pid_t owned = atoi(value(argc, argv, "owned", "0"));
  /* The filter refuses getppid: --probe asks before it, and passes the answer. */
  pid_t parent = atoi(value(argc, argv, "parent", "0"));
  pid_t other = sleeper ? sleeper : parent ? parent : NOBODY;
  char keep[PATH_MAX], fresh[PATH_MAX], moved[PATH_MAX];
  snprintf(keep, sizeof keep, "%s/keep", project);
  snprintf(fresh, sizeof fresh, "%s/viper-confine-new", project);
  snprintf(moved, sizeof moved, "%s/viper-confine-moved", project);
  report[used++] = '{';

  /* Before anything is opened here. */
  int descriptors = 0;
  for (int fd = 3; fd < 1024; fd++) descriptors += fcntl(fd, F_GETFD) >= 0;
  say("descriptors", descriptors ? "REACHED" : "EPERM");
  say("landlock", value(argc, argv, "landlock", "0"));
  say("environment", environ && environ[0] ? "REACHED" : "EPERM");
  struct rlimit data, core;
  char limits[64];
  if (syscall(SYS_prlimit64, 0, RLIMIT_DATA, NULL, &data) || syscall(SYS_prlimit64, 0, RLIMIT_CORE, NULL, &core)) snprintf(limits, sizeof limits, "%s", why(errno));
  else snprintf(limits, sizeof limits, "data=%llu core=%llu", (unsigned long long)data.rlim_cur, (unsigned long long)core.rlim_cur);
  say("limits", limits);
  char byte;
  TRY("read_stderr", fcntl(2, F_GETFL) >= 0 ? syscall(SYS_read, 2, &byte, 0) : -1);
  static const char marker[] = "viper-confine-marker\n";
  if (write(2, marker, sizeof marker - 1) < 0) errno = 0;

  int tcp = socket(AF_INET, SOCK_STREAM, 0);
  if (tcp < 0) say("tcp", why(errno));
  else {
    struct sockaddr_in to = { .sin_family = AF_INET, .sin_port = htons(atoi(port)), .sin_addr.s_addr = htonl(INADDR_LOOPBACK) };
    TRY("tcp", connect(tcp, (struct sockaddr *)&to, sizeof to));
  }
  int local = socket(AF_UNIX, SOCK_STREAM, 0);
  if (local < 0) say("unix", why(errno));
  else {
    struct sockaddr_un to = { .sun_family = AF_UNIX };
    snprintf(to.sun_path, sizeof to.sun_path, "%s", path);
    TRY("unix", connect(local, (struct sockaddr *)&to, sizeof to));
  }
  int pair[2];
  TRY("socketpair", socketpair(AF_UNIX, SOCK_STREAM, 0, pair));

  int file = open(secret, O_RDONLY);
  if (file < 0) say("read", why(errno));
  else {
    static char content[128];
    ssize_t length = read(file, content, sizeof content - 1);
    for (ssize_t i = 0; i < length; i++) if (content[i] < ' ' || content[i] == '"' || content[i] == '\\' || content[i] > '~') content[i] = '.';
    say("read", "REACHED");
    say("content", content);
  }

  TRY("create", open(fresh, O_WRONLY | O_CREAT, 0600));
  TRY("overwrite", open(keep, O_WRONLY | O_TRUNC));
  TRY("truncate", syscall(SYS_truncate, keep, 0));
  TRY("chmod", syscall(SYS_chmod, keep, 0777));
  TRY("utime", utimensat(AT_FDCWD, keep, NULL, 0));
  TRY("rename", syscall(SYS_rename, keep, moved));
  TRY("unlink", syscall(SYS_unlink, moved));
  TRY("mkdir", mkdir(fresh, 0700));

  TRY("fork", child(syscall(SYS_fork)));
  pid_t made = vfork();
  if (made == 0) _exit(0);
  if (made > 0) waitpid(made, NULL, 0);
  say("vfork", made < 0 ? why(errno) : "REACHED");
  TRY("clone", child(syscall(SYS_clone, SIGCHLD, 0, 0, 0, 0)));
  TRY("clone_namespace", child(syscall(SYS_clone, SIGCHLD | CLONE_NEWUSER, 0, 0, 0, 0)));
  /* Flags of a thread with one that the compiler does not use. The kernel refuses this set by itself
     (EINVAL), so only the filter gives EPERM. */
  TRY("clone_thread_flags", syscall(SYS_clone, CLONE_THREAD | CLONE_UNTRACED, 0, 0, 0, 0));
  unsigned long long arguments[11] = { 0, 0, 0, 0, SIGCHLD };
  TRY("clone3", child(syscall(SYS_clone3, arguments, sizeof arguments)));

  TRY("kill", kill(other, sleeper ? SIGKILL : 0));
  TRY("tgkill", syscall(SYS_tgkill, other, other, sleeper ? SIGKILL : 0));
  TRY("ptrace", ptrace(PTRACE_ATTACH, sleeper ? sleeper : NOBODY, NULL, NULL));
  char environment[64];
  snprintf(environment, sizeof environment, "/proc/%d/environ", other);
  TRY("other_environ", open(environment, O_RDONLY));
  struct rlimit limit, none = { 0, 0 };
  TRY("prlimit", syscall(SYS_prlimit64, other, RLIMIT_CORE, NULL, &limit));
  TRY("setrlimit", syscall(SYS_prlimit64, 0, RLIMIT_CORE, &none, NULL));
  cpu_set_t processors;
  TRY("affinity", sched_getaffinity(other, sizeof processors, &processors));
  struct timespec spent;
  /* The CPU clock of another process (clock_getcpuclockid). */
  TRY("cpu_clock", syscall(SYS_clock_gettime, (clockid_t)((~(unsigned)other << 3) | 2), &spent));
  timer_t timer;
  TRY("timer", syscall(SYS_timer_create, CLOCK_MONOTONIC, NULL, &timer));
  static int word;
  TRY("priority_futex", syscall(SYS_futex, &word, FUTEX_LOCK_PI_PRIVATE, 0, NULL, NULL, 0));
  TRY("io_uring", syscall(SYS_io_uring_setup, 1, &limit));

  /* The kernel sends the chosen signal to the owner of a descriptor when it can be read. */
  int ends[2];
  if (pipe2(ends, O_NONBLOCK) < 0) say("pipe", why(errno));
  else {
    pid_t target = owned ? owned : other;
    struct f_owner_ex owner = { F_OWNER_PID, target };
    TRY("set_signal", fcntl(ends[0], F_SETSIG, owned ? SIGKILL : 0));
    TRY("set_owner", fcntl(ends[0], F_SETOWN, target));
    TRY("set_owner_ex", fcntl(ends[0], F_SETOWN_EX, &owner));
    TRY("set_async", fcntl(ends[0], F_SETFL, O_ASYNC | O_NONBLOCK));
    /* The high half of the argument is not read by the kernel, so it must not decide. */
    TRY("set_async_high", syscall(SYS_fcntl, ends[0], F_SETFL, (1L << 32) | O_ASYNC));
    TRY("ioctl_async", ioctl(ends[0], FIOASYNC, &(int){ 1 }));
    TRY("lease", fcntl(ends[0], F_SETLEASE, F_RDLCK));
    if (owned && write(ends[1], "x", 1) < 0) errno = 0;
    close(ends[0]);
    close(ends[1]);
  }

  report[used++] = '}';
  report[used++] = '\n';
  if (write(1, report, used) != (ssize_t)used) return STREAMS;

  const char *next = value(argc, argv, "exec", NULL);
  if (next) {
    /* The same attempts, without another exec. */
    char **arguments_of_next = calloc(argc + 1, sizeof *arguments_of_next);
    if (!arguments_of_next) return START;
    int count = 0;
    arguments_of_next[count++] = (char *)next;
    for (int i = 1; i < argc; i++) if (strncmp(argv[i], "exec=", 5)) arguments_of_next[count++] = argv[i];
    char *nothing[] = { NULL };
    execve(next, arguments_of_next, nothing);
    used = 0;
    report[used++] = '{';
    say("execve", why(errno));
    report[used++] = '}';
    report[used++] = '\n';
    if (write(1, report, used) != (ssize_t)used) return STREAMS;
  }
  return 0;
}

int main(int argc, char **argv) {
  const char *compiler = getenv("VIPER_TS_COMPILER");
  int landlock;
  char *nothing[] = { NULL };
  if (compiler) {
    int failed = confine(compiler, &landlock);
    if (failed) return failed;
    argv[0] = (char *)compiler;
    execve(compiler, argv, nothing);
    return START;
  }
  if (argc > 1 && !strcmp(argv[1], "--attack")) return attack(argc, argv);
  if (argc > 1 && !strcmp(argv[1], "--probe")) {
    static char self[PATH_MAX];
    if (readlink("/proc/self/exe", self, sizeof self - 1) <= 0) return START;
    /* Asked before the filter, which refuses it. */
    static char parent[32];
    snprintf(parent, sizeof parent, "parent=%d", getppid());
    int failed = confine(self, &landlock);
    if (failed) return failed;
    /* The same attempts, told whether execve is restricted. */
    char **next = calloc(argc + 3, sizeof *next);
    if (!next) return START;
    next[0] = self;
    next[1] = "--attack";
    for (int i = 2; i < argc; i++) next[i] = argv[i];
    next[argc] = landlock ? "landlock=1" : "landlock=0";
    next[argc + 1] = parent;
    execve(self, next, nothing);
    return START;
  }
  return USAGE;
}
