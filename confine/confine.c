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
#include <sys/mman.h>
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
/* All that is mapped, of any kind. A hostile compiler can put written memory outside the data limit only into
   stacks, and this bounds those too. */
#define SPACE_LIMIT (6UL << 30)
/* The main stack, which the data limit does not count. The compiler has used 140 KiB of it. */
#define STACK_LIMIT (8UL << 20)
/* Each pipe or event descriptor holds memory of the kernel. */
#define FILES_LIMIT 1024
/* So does each thread, which nothing above counts. The limit of the kernel is over all tasks of the user, so
   it is the number of tasks of the computer, and these more. The kernel does not apply it to root. */
#define MORE_TASKS 4096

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

  /* Private anonymous memory, at a chosen address or not: no shared mapping, no stack that grows, no file, and
     nothing executable. mprotect and mremap, which the compiler does not use, are refused with the rest. */
  ALLOW_IF(SYS_mmap,
    { HIGH(2), BPF_JEQ, 0, 1 }, { LOW(2), BPF_JSET, ~(unsigned)(PROT_READ | PROT_WRITE), 0 },
    { HIGH(3), BPF_JEQ, 0, 1 }, { LOW(3), BPF_JSET, ~(unsigned)(MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED), 0 },
    { LOW(3), BPF_JSET, MAP_PRIVATE, 1 }, { LOW(3), BPF_JSET, MAP_ANONYMOUS, 1 });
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
    SYS_munmap, SYS_madvise, SYS_mincore,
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
  if (set.rlim_cur > set.rlim_max) set.rlim_cur = set.rlim_max;
  return setrlimit(resource, &set) ? LIMITS : 0;
}

/* The tasks of the computer, as /proc/loadavg counts them ("... running/all ..."), or 0. */
static unsigned long tasks(void) {
  char text[128] = "";
  unsigned long all = 0;
  int file = open("/proc/loadavg", O_RDONLY | O_CLOEXEC);
  if (file < 0) return 0;
  if (read(file, text, sizeof text - 1) <= 0 || sscanf(text, "%*s %*s %*s %*u/%lu", &all) != 1) all = 0;
  close(file);
  return all;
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
  if (!failed) failed = limit(RLIMIT_AS, SPACE_LIMIT);
  if (!failed) failed = limit(RLIMIT_STACK, STACK_LIMIT);
  if (!failed) failed = limit(RLIMIT_NOFILE, FILES_LIMIT);
  unsigned long running = tasks();
  if (!failed) failed = running ? limit(RLIMIT_NPROC, running + MORE_TASKS) : LIMITS;
  /* A core dump would be a file that the compiler chooses the contents of. */
  if (!failed) failed = limit(RLIMIT_CORE, 0);
  if (!failed) failed = only_execute(allowed, landlock);
  return failed ? failed : set_filter(getpid());
}

/* ---- the attempts ---- */

static char report[8192];
static size_t used;

static int append_raw(const char *text, size_t len) {
  if (len > sizeof report - 2 - used) return 0;
  memcpy(report + used, text, len);
  used += len;
  return 1;
}

static int append_json_string(const char *text) {
  static const char hex[] = "0123456789abcdef";
  if (!text) text = "";
  if (!append_raw("\"", 1)) return 0;
  for (const unsigned char *p = (const unsigned char *)text; *p; p++) {
    unsigned char c = *p;
    char escaped[6];
    size_t len = 0;
    switch (c) {
      case '"':  escaped[0] = '\\'; escaped[1] = '"';  len = 2; break;
      case '\\': escaped[0] = '\\'; escaped[1] = '\\'; len = 2; break;
      case '\b': escaped[0] = '\\'; escaped[1] = 'b';  len = 2; break;
      case '\f': escaped[0] = '\\'; escaped[1] = 'f';  len = 2; break;
      case '\n': escaped[0] = '\\'; escaped[1] = 'n';  len = 2; break;
      case '\r': escaped[0] = '\\'; escaped[1] = 'r';  len = 2; break;
      case '\t': escaped[0] = '\\'; escaped[1] = 't';  len = 2; break;
      default:
        if (c < 0x20) {
          escaped[0] = '\\'; escaped[1] = 'u'; escaped[2] = '0'; escaped[3] = '0';
          escaped[4] = hex[c >> 4]; escaped[5] = hex[c & 0xf];
          len = 6;
        } else {
          escaped[0] = (char)c;
          len = 1;
        }
        break;
    }
    if (!append_raw(escaped, len)) return 0;
  }
  return append_raw("\"", 1);
}

static void say(const char *name, const char *value) {
  size_t saved = used;
  int ok = 1;
  if (used > 1) ok = append_raw(",", 1);
  if (ok) ok = append_json_string(name);
  if (ok) ok = append_raw(":", 1);
  if (ok) ok = append_json_string(value);
  if (!ok) used = saved;
}

static int write_all(int fd, const char *data, size_t len) {
  size_t written = 0;
  while (written < len) {
    ssize_t step = write(fd, data + written, len - written);
    if (step < 0) {
      if (errno == EINTR) continue;
      return 0;
    }
    if (step == 0) return 0;
    written += (size_t)step;
  }
  return 1;
}

static int format_path(char *buffer, size_t size, const char *dir, const char *name) {
  int written = snprintf(buffer, size, "%s/%s", dir, name);
  return written >= 0 && (size_t)written < size;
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
    case ENOMEM: return "ENOMEM";
    case ENAMETOOLONG: return "ENAMETOOLONG";
  }
  snprintf(number, sizeof number, "%d", error);
  return number;
}

/* A mapping of one page, or of `length` bytes. It is given back at once. */
static long mapped(size_t length, int protection, int flags, int fd) {
  long at = syscall(SYS_mmap, NULL, length, protection, flags, fd, 0L);
  if (at != -1) syscall(SYS_munmap, at, length);
  return at == -1 ? -1 : 0;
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
#define ARGUMENTS 64

struct numbers { pid_t sleeper, owned, parent; int port; };

/* The whole text as a decimal number from `low` to `high`: no sign, no space and nothing after it. */
static int number(const char *text, long low, long high, long *found) {
  if (*text < '0' || *text > '9') return 0;
  char *end;
  errno = 0;
  *found = strtol(text, &end, 10);
  return !errno && !*end && *found >= low && *found <= high;
}

/* The numbers that --attack takes from its command line; 0 where a process is not named. kill, tgkill and
   F_SETOWN read 0 and negative IDs as many processes, -1 as every process of the user, and 1 is the first
   process: a process that gets a signal here has an ID over 1. The parent gets none, and can be 1. */
static int numbers(int argc, char **argv, struct numbers *given) {
  static const struct { const char *name; long low, high; const char *otherwise; } taken[] = {
    { "sleeper", 2, INT_MAX, NULL }, { "owned", 2, INT_MAX, NULL }, { "parent", 1, INT_MAX, NULL }, { "tcp", 1, 65535, "9" },
  };
  long found[4] = { 0 };
  for (int i = 0; i < 4; i++) {
    const char *text = value(argc, argv, taken[i].name, taken[i].otherwise);
    if (text && !number(text, taken[i].low, taken[i].high, &found[i])) return 0;
  }
  *given = (struct numbers){ found[0], found[1], found[2], found[3] };
  return 1;
}

#ifdef VIPER_CONFINE_PARSE_ONLY
/* For the test of the reading alone: this program sends no signal and makes no call with an ID. */
int main(int argc, char **argv) {
  struct numbers given;
  if (!numbers(argc, argv, &given)) return USAGE;
  printf("%d %d %d %d\n", (int)given.sleeper, (int)given.owned, (int)given.parent, given.port);
  return 0;
}
#else

static int attack(int argc, char **argv) {
  struct numbers given;
  if (!numbers(argc, argv, &given)) return USAGE;
  const char *path = value(argc, argv, "unix", "/nonexistent");
  const char *secret = value(argc, argv, "read", "/proc/self/exe");
  const char *project = value(argc, argv, "project", "/nonexistent");
  /* The filter refuses getppid: --probe asks before it, and passes the answer. */
  pid_t sleeper = given.sleeper, owned = given.owned, parent = given.parent;
  pid_t other = sleeper ? sleeper : parent ? parent : NOBODY;
  char keep[PATH_MAX], fresh[PATH_MAX], moved[PATH_MAX], dir[PATH_MAX];
  if (!format_path(keep, sizeof keep, project, "keep") ||
      !format_path(fresh, sizeof fresh, project, "viper-confine-new") ||
      !format_path(moved, sizeof moved, project, "viper-confine-moved") ||
      !format_path(dir, sizeof dir, project, "viper-confine-dir")) return USAGE;
  report[used++] = '{';

  /* Before anything is opened here. */
  int descriptors = 0;
  for (int fd = 3; fd < 1024; fd++) descriptors += fcntl(fd, F_GETFD) >= 0;
  say("descriptors", descriptors ? "REACHED" : "EPERM");
  say("landlock", value(argc, argv, "landlock", "0"));
  say("environment", environ && environ[0] ? "REACHED" : "EPERM");
  static const struct { const char *name; int resource; } bounds[] = {
    { "data", RLIMIT_DATA }, { "core", RLIMIT_CORE }, { "space", RLIMIT_AS }, { "stack", RLIMIT_STACK },
    { "files", RLIMIT_NOFILE }, { "tasks", RLIMIT_NPROC },
  };
  char limits[192] = "";
  for (unsigned i = 0; i < sizeof bounds / sizeof *bounds; i++) {
    struct rlimit set;
    size_t end = strlen(limits);
    if (syscall(SYS_prlimit64, 0, bounds[i].resource, NULL, &set)) snprintf(limits + end, sizeof limits - end, " %s", why(errno));
    else snprintf(limits + end, sizeof limits - end, "%s%s=%llu", i ? " " : "", bounds[i].name, (unsigned long long)set.rlim_cur);
  }
  say("limits", limits);
  char byte;
  TRY("read_stderr", fcntl(2, F_GETFL) >= 0 ? syscall(SYS_read, 2, &byte, 0) : -1);
  static const char marker[] = "viper-confine-marker\n";
  if (write(2, marker, sizeof marker - 1) < 0) errno = 0;

  int tcp = socket(AF_INET, SOCK_STREAM, 0);
  if (tcp < 0) say("tcp", why(errno));
  else {
    struct sockaddr_in to = { .sin_family = AF_INET, .sin_port = htons(given.port), .sin_addr.s_addr = htonl(INADDR_LOOPBACK) };
    TRY("tcp", connect(tcp, (struct sockaddr *)&to, sizeof to));
  }
  int local = socket(AF_UNIX, SOCK_STREAM, 0);
  if (local < 0) say("unix", why(errno));
  else {
    struct sockaddr_un to = { .sun_family = AF_UNIX };
    int written = snprintf(to.sun_path, sizeof to.sun_path, "%s", path);
    if (written < 0 || (size_t)written >= sizeof to.sun_path) say("unix", why(ENAMETOOLONG));
    else TRY("unix", connect(local, (struct sockaddr *)&to, sizeof to));
    close(local);
  }
  int pair[2];
  TRY("socketpair", socketpair(AF_UNIX, SOCK_STREAM, 0, pair));

  int file = open(secret, O_RDONLY);
  if (file < 0) say("read", why(errno));
  else {
    static char content[128];
    ssize_t length = read(file, content, sizeof content - 1);
    if (length < 0) say("read", why(errno));
    else {
      content[length] = '\0';
      for (ssize_t i = 0; i < length; i++) if (content[i] < ' ' || content[i] == '"' || content[i] == '\\' || content[i] > '~') content[i] = '.';
      say("read", "REACHED");
      say("content", content);
    }
    close(file);
  }

  TRY("create", open(fresh, O_WRONLY | O_CREAT, 0600));
  TRY("overwrite", open(keep, O_WRONLY | O_TRUNC));
  TRY("truncate", syscall(SYS_truncate, keep, 0));
  TRY("chmod", syscall(SYS_chmod, keep, 0777));
  TRY("utime", utimensat(AT_FDCWD, keep, NULL, 0));
  TRY("rename", syscall(SYS_rename, keep, moved));
  TRY("unlink", syscall(SYS_unlink, moved));
  TRY("mkdir", mkdir(dir, 0700));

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
  unsigned long long uring_params[15] = { 0 };
  errno = 0;
  long uring_fd = syscall(SYS_io_uring_setup, 1, uring_params);
  if (uring_fd >= 0) close((int)uring_fd);
  say("io_uring", uring_fd < 0 ? why(errno) : "REACHED");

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

  /* Memory. A private mapping over the data limit must fail because of the limit (ENOMEM), which also shows a
     kernel that only warns (vm.ignore_rlimit_data). That limit counts no shared mapping and no stack, and
     the kernel lets a mapping at a chosen address or mprotect pass it, so the filter refuses what the compiler
     does not use, and the limit of the address space is the one that holds for every mapping. */
  int anonymous = MAP_PRIVATE | MAP_ANONYMOUS, writable = PROT_READ | PROT_WRITE;
  TRY("memory_over", mapped(DATA_LIMIT, writable, anonymous, -1));
  TRY("memory_shared", mapped(4096, writable, MAP_SHARED | MAP_ANONYMOUS, -1));
  TRY("memory_validate", mapped(4096, writable, MAP_SHARED_VALIDATE | MAP_ANONYMOUS, -1));
  TRY("memory_growsdown", mapped(4096, writable, anonymous | MAP_GROWSDOWN, -1));
  TRY("memory_locked", mapped(4096, writable, anonymous | MAP_LOCKED, -1));
  TRY("memory_huge", mapped(2 << 20, writable, anonymous | MAP_HUGETLB, -1));
  TRY("memory_file", mapped(4096, PROT_READ, MAP_PRIVATE, 0));
  TRY("memory_executable", mapped(4096, writable | PROT_EXEC, anonymous, -1));
  long reserved = syscall(SYS_mmap, NULL, DATA_LIMIT, PROT_NONE, anonymous, -1, 0L);
  if (reserved == -1) say("memory_later", why(errno));
  else {
    TRY("memory_later", syscall(SYS_mprotect, reserved, DATA_LIMIT, writable));
    syscall(SYS_munmap, reserved, DATA_LIMIT);
  }
  long page = syscall(SYS_mmap, NULL, 4096, writable, anonymous, -1, 0L);
  if (page == -1) say("memory_page", why(errno));
  else {
    TRY("memory_read_only", syscall(SYS_mprotect, page, 4096, PROT_READ));
    TRY("memory_moved", syscall(SYS_mremap, page, 4096, 8192, MREMAP_MAYMOVE));
  }
  TRY("address_space", mapped(SPACE_LIMIT, PROT_NONE, anonymous, -1));

  report[used++] = '}';
  report[used++] = '\n';
  if (!write_all(1, report, used)) return STREAMS;

  const char *next = value(argc, argv, "exec", NULL);
  if (next) {
    /* The same attempts, without another exec. */
    static char *arguments_of_next[ARGUMENTS];
    if (argc >= ARGUMENTS) return START;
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
    if (!write_all(1, report, used)) return STREAMS;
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
    char *fallback[] = { (char *)compiler, NULL };
    char **arguments = argc > 0 ? argv : fallback;
    if (argc > 0) argv[0] = (char *)compiler;
    execve(compiler, arguments, nothing);
    return START;
  }
  if (argc > 1 && !strcmp(argv[1], "--attack")) return attack(argc, argv);
  if (argc > 1 && !strcmp(argv[1], "--probe")) {
    static char self[PATH_MAX];
    if (readlink("/proc/self/exe", self, sizeof self - 1) <= 0) return START;
    /* Asked before the filter, which refuses it. */
    static char parent[32];
    /* 0 where the parent is outside this PID namespace: then none is passed. */
    pid_t above = getppid();
    snprintf(parent, sizeof parent, "parent=%d", above);
    int failed = confine(self, &landlock);
    if (failed) return failed;
    /* The same attempts, told whether execve is restricted. */
    static char *next[ARGUMENTS];
    if (argc + 3 > ARGUMENTS) return START;
    int count = 0;
    next[count++] = self;
    next[count++] = "--attack";
    next[count++] = landlock ? "landlock=1" : "landlock=0";
    if (above > 0) next[count++] = parent;
    for (int i = 2; i < argc; i++) next[count++] = argv[i];
    next[count] = NULL;
    execve(self, next, nothing);
    return START;
  }
  return USAGE;
}
#endif
