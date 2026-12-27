#include "breact_qjs.h"
#include "../../../third_party/quickjs-ng/quickjs.h"

#include <limits.h>
#include <math.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#  ifndef WIN32_LEAN_AND_MEAN
#    define WIN32_LEAN_AND_MEAN
#  endif
#  ifndef _WIN32_WINNT
#    define _WIN32_WINNT 0x0A00
#  endif
#  include <windows.h>
#  include <processthreadsapi.h>
#  include <process.h>
#else
#  include <errno.h>
#  include <pthread.h>
#  include <time.h>
#  include <unistd.h>
#  ifdef __linux__
#    include <sys/syscall.h>
#  endif
#endif

#if defined(__has_feature)
#  if __has_feature(address_sanitizer) || __has_feature(thread_sanitizer)
#    define BREACT_HAS_SANITIZER 1
#  endif
#endif
#if !defined(BREACT_HAS_SANITIZER) && (defined(__SANITIZE_ADDRESS__) || defined(__SANITIZE_THREAD__))
#  define BREACT_HAS_SANITIZER 1
#endif

#define BREACT_DEFAULT_OS_STACK_BYTES   (2u * 1024u * 1024u)
#define BREACT_DEFAULT_JS_STACK_BYTES   (2u * 1024u * 1024u)
#define BREACT_DEFAULT_BUFFER_CAPACITY  (64u * 1024u)
#define BREACT_DEFAULT_RAF_INTERVAL_MS  16u
#define BREACT_RAF_MANUAL_ONLY          0xFFFFFFFFu

#define BREACT_BC_HEADER_LEN            20u
#define BREACT_BC_FORMAT_VERSION        1u
#define BREACT_BC_FLAG_TRUSTED          1u

#define BREACT_MAX_RUNTIMES             64u
#define BREACT_MAX_CANCELLED_ROOTS      128u

/* ---------- Cross-platform OS primitives ---------- */

#ifdef _WIN32
typedef CRITICAL_SECTION breact_mutex_t;
typedef CONDITION_VARIABLE breact_cond_t;
typedef HANDLE breact_thread_t;

static void breact_mutex_init(breact_mutex_t *m) { InitializeCriticalSection(m); }
static void breact_mutex_destroy(breact_mutex_t *m) { DeleteCriticalSection(m); }
static void breact_mutex_lock(breact_mutex_t *m) { EnterCriticalSection(m); }
static void breact_mutex_unlock(breact_mutex_t *m) { LeaveCriticalSection(m); }

static void breact_cond_init(breact_cond_t *c) { InitializeConditionVariable(c); }
static void breact_cond_destroy(breact_cond_t *c) { (void)c; }
static void breact_cond_signal(breact_cond_t *c) { WakeConditionVariable(c); }
static void breact_cond_broadcast(breact_cond_t *c) { WakeAllConditionVariable(c); }
static void breact_cond_wait(breact_cond_t *c, breact_mutex_t *m) {
    SleepConditionVariableCS(c, m, INFINITE);
}
static int breact_cond_timedwait_ms(breact_cond_t *c, breact_mutex_t *m, uint32_t ms) {
    DWORD wait_ms = (ms == INFINITE) ? (INFINITE - 1u) : (DWORD)ms;
    BOOL ok = SleepConditionVariableCS(c, m, wait_ms);
    return ok ? 0 : 1;
}

static uint64_t breact_now_ns(void) {
    LARGE_INTEGER freq;
    LARGE_INTEGER counter;
    if (!QueryPerformanceFrequency(&freq) || freq.QuadPart <= 0) {
        return 0u;
    }
    QueryPerformanceCounter(&counter);
    uint64_t ticks = (uint64_t)counter.QuadPart;
    uint64_t hz = (uint64_t)freq.QuadPart;
    uint64_t secs = ticks / hz;
    uint64_t rem = ticks % hz;
    return (secs * 1000000000ULL) + ((rem * 1000000000ULL) / hz);
}

static uint64_t breact_current_thread_id(void) {
    return (uint64_t)GetCurrentThreadId();
}

static uint64_t breact_current_stack_size(uint64_t fallback) {
    ULONG_PTR low = 0, high = 0;
    GetCurrentThreadStackLimits(&low, &high);
    if (high > low) {
        return (uint64_t)(high - low);
    }
    return fallback;
}

#else

typedef pthread_mutex_t breact_mutex_t;
typedef pthread_cond_t breact_cond_t;
typedef pthread_t breact_thread_t;

static void breact_mutex_init(breact_mutex_t *m) { pthread_mutex_init(m, NULL); }
static void breact_mutex_destroy(breact_mutex_t *m) { pthread_mutex_destroy(m); }
static void breact_mutex_lock(breact_mutex_t *m) { pthread_mutex_lock(m); }
static void breact_mutex_unlock(breact_mutex_t *m) { pthread_mutex_unlock(m); }

static void breact_cond_init(breact_cond_t *c) {
#if defined(__APPLE__)
    pthread_cond_init(c, NULL);
#else
    pthread_condattr_t attr;
    pthread_condattr_init(&attr);
    pthread_condattr_setclock(&attr, CLOCK_MONOTONIC);
    pthread_cond_init(c, &attr);
    pthread_condattr_destroy(&attr);
#endif
}

static void breact_cond_destroy(breact_cond_t *c) { pthread_cond_destroy(c); }
static void breact_cond_signal(breact_cond_t *c) { pthread_cond_signal(c); }
static void breact_cond_broadcast(breact_cond_t *c) { pthread_cond_broadcast(c); }
static void breact_cond_wait(breact_cond_t *c, breact_mutex_t *m) { pthread_cond_wait(c, m); }

static int breact_cond_timedwait_ns(breact_cond_t *c, breact_mutex_t *m, uint64_t wait_ns) {
    if (wait_ns == 0) {
        return 1;
    }
#if defined(__APPLE__)
    struct timespec rel;
    rel.tv_sec = (time_t)(wait_ns / 1000000000ULL);
    rel.tv_nsec = (long)(wait_ns % 1000000000ULL);
    int rc = pthread_cond_timedwait_relative_np(c, m, &rel);
    return (rc == ETIMEDOUT) ? 1 : 0;
#else
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    uint64_t total_ns = (uint64_t)ts.tv_nsec + (wait_ns % 1000000000ULL);
    ts.tv_sec += (time_t)(wait_ns / 1000000000ULL) + (time_t)(total_ns / 1000000000ULL);
    ts.tv_nsec = (long)(total_ns % 1000000000ULL);
    int rc = pthread_cond_timedwait(c, m, &ts);
    return (rc == ETIMEDOUT) ? 1 : 0;
#endif
}

static int breact_cond_timedwait_ms(breact_cond_t *c, breact_mutex_t *m, uint32_t ms) {
    return breact_cond_timedwait_ns(c, m, (uint64_t)ms * 1000000ULL);
}

static uint64_t breact_now_ns(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return ((uint64_t)ts.tv_sec * 1000000000ULL) + (uint64_t)ts.tv_nsec;
}

static uint64_t breact_current_thread_id(void) {
#if defined(__APPLE__)
    uint64_t tid = 0;
    pthread_threadid_np(NULL, &tid);
    return tid;
#elif defined(__linux__)
    return (uint64_t)syscall(SYS_gettid);
#else
    return (uint64_t)(uintptr_t)pthread_self();
#endif
}

static uint64_t breact_current_stack_size(uint64_t fallback) {
#if defined(__APPLE__)
    size_t sz = pthread_get_stacksize_np(pthread_self());
    return sz > 0 ? (uint64_t)sz : fallback;
#elif defined(__linux__)
    pthread_attr_t attr;
    size_t sz = 0;
    if (pthread_getattr_np(pthread_self(), &attr) == 0) {
        pthread_attr_getstacksize(&attr, &sz);
        pthread_attr_destroy(&attr);
    }
    return sz > 0 ? (uint64_t)sz : fallback;
#else
    return fallback;
#endif
}

#endif

/* ---------- Bytecode header utilities ---------- */

static uint32_t breact_fnv1a32(const uint8_t *data, size_t len) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < len; i++) {
        h ^= (uint32_t)data[i];
        h *= 16777619u;
    }
    return h;
}

static uint8_t breact_arch_tag(void) {
    const uint16_t probe = 0x0102u;
    const uint8_t is_be = (*((const uint8_t *)&probe) == 0x01u) ? 1u : 0u;
    return (uint8_t)(((uint8_t)sizeof(void *) << 1u) | is_be);
}

static void write_u32_le(uint8_t *dst, uint32_t v) {
    dst[0] = (uint8_t)(v & 0xFFu);
    dst[1] = (uint8_t)((v >> 8u) & 0xFFu);
    dst[2] = (uint8_t)((v >> 16u) & 0xFFu);
    dst[3] = (uint8_t)((v >> 24u) & 0xFFu);
}

static uint32_t read_u32_le(const uint8_t *src) {
    return ((uint32_t)src[0]) |
           ((uint32_t)src[1] << 8u) |
           ((uint32_t)src[2] << 16u) |
           ((uint32_t)src[3] << 24u);
}

/* ---------- Internal runtime structures ---------- */

typedef struct BreactRuntime BreactRuntime;

typedef struct BreactBufSlot {
    BreactRuntime *rt;
    uint32_t slot_id;
    uint8_t *data;
    size_t capacity;
    uint32_t state;
    uint64_t generation;
    uint32_t detach_cb_seen;
    uint32_t pending_commit_bytes;
} BreactBufSlot;

typedef enum BreactCmdKind {
    CMD_EVAL_SCRIPT = 1,
    CMD_COMPILE_BYTECODE = 2,
    CMD_EVAL_BYTECODE = 3,
    CMD_POST_MESSAGE = 4,
    CMD_POST_VSYNC = 5,
    CMD_RUN_GC = 6,
    CMD_DRAIN_IDLE = 7,
} BreactCmdKind;

typedef struct BreactSyncReply {
    breact_cond_t done_cv;
    int refcount;
    int done;
    int abandoned;
    int has_deadline;
    uint64_t deadline_ns;
    int32_t status;
    uint8_t *out_bytes;
    size_t out_len;
} BreactSyncReply;

typedef struct BreactCmdNode {
    struct BreactCmdNode *next;
    BreactCmdKind kind;
    char *filename;
    uint8_t *data;
    size_t data_len;
    uint32_t msg_kind;
    uint32_t root_id;
    uint64_t epoch;
    uint64_t seq;
    double vsync_ms;
    BreactSyncReply *reply; /* NULL for async commands */
} BreactCmdNode;

typedef struct BreactUiEventNode {
    struct BreactUiEventNode *next;
    BreactEvent ev;
    uint8_t *text;
    size_t text_len;
} BreactUiEventNode;

typedef struct BreactPendingMeasure {
    int active;
    int done;
    uint64_t request_id;
    uint32_t root_id;
    uint64_t epoch;
    uint64_t commit_seq;
    uint32_t node_id;
    uint32_t reply_status;
    BreactMetrics metrics;
} BreactPendingMeasure;

typedef struct BreactCancelledRoot {
    uint32_t root_id;
    uint64_t max_epoch;
} BreactCancelledRoot;

/* JS-thread-only structures (never touched by UI thread). */
typedef struct BreactMacroNode {
    struct BreactMacroNode *next;
    JSValue port;
    JSValue data;
} BreactMacroNode;

typedef struct BreactTimerNode {
    struct BreactTimerNode *next;
    uint64_t id;
    uint64_t due_ns;
    JSValue callback;
    int argc;
    JSValue *argv;
} BreactTimerNode;

typedef struct BreactRafNode {
    struct BreactRafNode *next;
    uint64_t id;
    JSValue callback;
} BreactRafNode;

struct BreactRuntime {
    breact_mutex_t mu;
    breact_cond_t js_cv;
    breact_cond_t ui_cv;
    breact_cond_t measure_cv;
    breact_cond_t pool_cv;

    breact_thread_t js_thread;
    int thread_started;
    int js_ready;
    int js_init_failed;
    int shutdown;

    uint64_t start_ns;
    uint64_t requested_os_stack_bytes;
    uint64_t js_max_stack_bytes;
    uint64_t memory_limit_bytes;
    uint32_t buffer_capacity;
    uint32_t raf_interval_ms;

    BreactBufSlot slots[BREACT_BUFFER_POOL_SIZE];

    BreactCmdNode *cmd_head;
    BreactCmdNode *cmd_tail;

    BreactUiEventNode *ev_head;
    BreactUiEventNode *ev_tail;
    uint32_t pending_ui_events;

    uint64_t next_measure_id;
    BreactPendingMeasure pending_measure;

    BreactCancelledRoot cancelled_roots[BREACT_MAX_CANCELLED_ROOTS];
    size_t cancelled_root_count;

    uint8_t *overflow_buf;
    size_t overflow_len;

    BreactStats stats;

    /* JS-thread-only event loop state */
    JSRuntime *qjs_rt;
    JSContext *qjs_ctx;
    JSValue msg_handler;

    BreactMacroNode *macro_head;
    BreactMacroNode *macro_tail;

    uint64_t next_timer_id;
    BreactTimerNode *timers;

    uint64_t next_raf_id;
    BreactRafNode *raf_head;
    BreactRafNode *raf_tail;
    BreactRafNode *raf_active_head;
    uint64_t next_auto_raf_ns;
};

/* ---------- Global runtime handle registry ---------- */

typedef struct BreactHandleEntry {
    BreactRuntime *rt;
    uint64_t gen;
    uint32_t in_flight;
    int closing;
} BreactHandleEntry;

#ifdef _WIN32
static INIT_ONCE g_table_once = INIT_ONCE_STATIC_INIT;
static breact_mutex_t g_table_mu;
static breact_cond_t g_table_cv;
static BOOL CALLBACK init_table_cb(PINIT_ONCE once, PVOID param, PVOID *ctx) {
    (void)once; (void)param; (void)ctx;
    breact_mutex_init(&g_table_mu);
    breact_cond_init(&g_table_cv);
    return TRUE;
}
static void ensure_table_init(void) {
    InitOnceExecuteOnce(&g_table_once, init_table_cb, NULL, NULL);
}
#else
static pthread_mutex_t g_table_mu = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t g_table_cv = PTHREAD_COND_INITIALIZER;
static void ensure_table_init(void) {}
#endif

static BreactHandleEntry g_handles[BREACT_MAX_RUNTIMES];
static uint64_t g_next_handle_gen = 1u;

static uint64_t encode_handle(uint32_t idx, uint64_t gen) {
    return (gen << 16u) | (uint64_t)(idx + 1u);
}

static int decode_handle(uint64_t handle, uint32_t *out_idx, uint64_t *out_gen) {
    uint64_t raw_idx = handle & 0xFFFFu;
    uint64_t gen = handle >> 16u;
    if (raw_idx == 0u || raw_idx > BREACT_MAX_RUNTIMES || gen == 0u) {
        return 0;
    }
    *out_idx = (uint32_t)(raw_idx - 1u);
    *out_gen = gen;
    return 1;
}

static BreactRuntime *acquire_handle(uint64_t handle) {
    uint32_t idx = 0;
    uint64_t gen = 0;
    if (!decode_handle(handle, &idx, &gen)) {
        return NULL;
    }
    ensure_table_init();
    breact_mutex_lock(&g_table_mu);
    BreactHandleEntry *e = &g_handles[idx];
    BreactRuntime *rt = NULL;
    if (e->rt != NULL && e->gen == gen && !e->closing) {
        e->in_flight++;
        rt = e->rt;
    }
    breact_mutex_unlock(&g_table_mu);
    return rt;
}

static void release_handle(uint64_t handle) {
    uint32_t idx = 0;
    uint64_t gen = 0;
    if (!decode_handle(handle, &idx, &gen)) {
        return;
    }
    breact_mutex_lock(&g_table_mu);
    BreactHandleEntry *e = &g_handles[idx];
    if (e->gen == gen && e->in_flight > 0u) {
        e->in_flight--;
        if (e->closing && e->in_flight == 0u) {
            breact_cond_broadcast(&g_table_cv);
        }
    }
    breact_mutex_unlock(&g_table_mu);
}

/* ---------- Queue and helper utilities ---------- */

static void push_ui_event_locked(
    BreactRuntime *rt,
    const BreactEvent *ev,
    const uint8_t *text,
    size_t text_len
) {
    BreactUiEventNode *node = (BreactUiEventNode *)calloc(1, sizeof(BreactUiEventNode));
    if (!node) {
        return;
    }
    node->ev = *ev;
    if (text && text_len > 0) {
        node->text = (uint8_t *)malloc(text_len);
        if (node->text) {
            memcpy(node->text, text, text_len);
            node->text_len = text_len;
            node->ev.byte_len = (uint32_t)text_len;
        }
    }
    if (rt->ev_tail) {
        rt->ev_tail->next = node;
    } else {
        rt->ev_head = node;
    }
    rt->ev_tail = node;
    rt->pending_ui_events++;
    rt->stats.pending_ui_events = rt->pending_ui_events;
    breact_cond_broadcast(&rt->ui_cv);
}

static void push_ui_event(
    BreactRuntime *rt,
    const BreactEvent *ev,
    const uint8_t *text,
    size_t text_len
) {
    breact_mutex_lock(&rt->mu);
    push_ui_event_locked(rt, ev, text, text_len);
    breact_mutex_unlock(&rt->mu);
}

static int is_root_cancelled_locked(const BreactRuntime *rt, uint32_t root_id, uint64_t epoch) {
    for (size_t i = 0; i < rt->cancelled_root_count; i++) {
        if (rt->cancelled_roots[i].root_id == root_id) {
            return epoch <= rt->cancelled_roots[i].max_epoch;
        }
    }
    return 0;
}

static void record_root_cancelled_locked(BreactRuntime *rt, uint32_t root_id, uint64_t epoch) {
    for (size_t i = 0; i < rt->cancelled_root_count; i++) {
        if (rt->cancelled_roots[i].root_id == root_id) {
            if (epoch > rt->cancelled_roots[i].max_epoch) {
                rt->cancelled_roots[i].max_epoch = epoch;
            }
            return;
        }
    }
    if (rt->cancelled_root_count < BREACT_MAX_CANCELLED_ROOTS) {
        rt->cancelled_roots[rt->cancelled_root_count].root_id = root_id;
        rt->cancelled_roots[rt->cancelled_root_count].max_epoch = epoch;
        rt->cancelled_root_count++;
    } else {
        /* Shift oldest entry out if saturated. */
        memmove(
            &rt->cancelled_roots[0],
            &rt->cancelled_roots[1],
            (BREACT_MAX_CANCELLED_ROOTS - 1u) * sizeof(BreactCancelledRoot)
        );
        rt->cancelled_roots[BREACT_MAX_CANCELLED_ROOTS - 1u].root_id = root_id;
        rt->cancelled_roots[BREACT_MAX_CANCELLED_ROOTS - 1u].max_epoch = epoch;
    }
}

static char *format_js_exception(JSContext *ctx, size_t *out_len) {
    JSValue exc = JS_GetException(ctx);
    const char *msg = JS_ToCString(ctx, exc);
    const char *stack = NULL;
    JSValue stack_val = JS_UNDEFINED;
    if (JS_IsObject(exc)) {
        stack_val = JS_GetPropertyStr(ctx, exc, "stack");
        if (!JS_IsUndefined(stack_val) && !JS_IsNull(stack_val) && !JS_IsException(stack_val)) {
            stack = JS_ToCString(ctx, stack_val);
        }
    }
    const char *m = msg ? msg : "<exception>";
    size_t m_len = strlen(m);
    size_t s_len = (stack && stack[0] != '\0') ? strlen(stack) : 0u;
    size_t total = m_len + (s_len > 0 ? (1u + s_len) : 0u);
    char *buf = (char *)malloc(total + 1u);
    if (buf) {
        memcpy(buf, m, m_len);
        if (s_len > 0) {
            buf[m_len] = '\n';
            memcpy(buf + m_len + 1u, stack, s_len);
        }
        buf[total] = '\0';
        if (out_len) {
            *out_len = total;
        }
    } else if (out_len) {
        *out_len = 0u;
    }
    if (stack) {
        JS_FreeCString(ctx, stack);
    }
    JS_FreeValue(ctx, stack_val);
    if (msg) {
        JS_FreeCString(ctx, msg);
    }
    JS_FreeValue(ctx, exc);
    return buf;
}

static void emit_async_exception(BreactRuntime *rt, JSContext *ctx) {
    size_t len = 0;
    char *err = format_js_exception(ctx, &len);
    BreactEvent ev;
    memset(&ev, 0, sizeof(ev));
    ev.kind = BREACT_EV_EXCEPTION;
    push_ui_event(rt, &ev, (const uint8_t *)err, len);
    free(err);
}

static void refresh_qjs_mem_stats(BreactRuntime *rt) {
    JSMemoryUsage usage;
    memset(&usage, 0, sizeof(usage));
    JS_ComputeMemoryUsage(rt->qjs_rt, &usage);
    breact_mutex_lock(&rt->mu);
    rt->stats.qjs_memory_used_bytes = usage.memory_used_size > 0 ? (uint64_t)usage.memory_used_size : 0u;
    rt->stats.qjs_malloc_size_bytes = usage.malloc_size > 0 ? (uint64_t)usage.malloc_size : 0u;
    rt->stats.qjs_obj_count = usage.obj_count > 0 ? (uint64_t)usage.obj_count : 0u;
    breact_mutex_unlock(&rt->mu);
}

#define BREACT_DRAIN_DONE      0
#define BREACT_DRAIN_SHUTDOWN  1
#define BREACT_DRAIN_TIMEOUT   2

static int drain_microtasks_ex(BreactRuntime *rt, const BreactSyncReply *reply) {
    JSContext *job_ctx = NULL;
    uint64_t drained = 0;
    int reason = BREACT_DRAIN_DONE;
    for (;;) {
        breact_mutex_lock(&rt->mu);
        int stop = rt->shutdown;
        int abandoned = (reply && reply->abandoned);
        int has_dl = (reply && reply->has_deadline);
        uint64_t dl = reply ? reply->deadline_ns : 0u;
        breact_mutex_unlock(&rt->mu);
        if (stop) {
            reason = BREACT_DRAIN_SHUTDOWN;
            break;
        }
        if (abandoned || (has_dl && breact_now_ns() >= dl)) {
            reason = BREACT_DRAIN_TIMEOUT;
            break;
        }
        int rc = JS_ExecutePendingJob(rt->qjs_rt, &job_ctx);
        if (rc == 0) {
            break;
        }
        if (rc < 0) {
            emit_async_exception(rt, job_ctx ? job_ctx : rt->qjs_ctx);
        }
        drained++;
    }
    if (drained > 0) {
        breact_mutex_lock(&rt->mu);
        rt->stats.total_microtasks_drained += drained;
        breact_mutex_unlock(&rt->mu);
    }
    return reason;
}

static int drain_microtasks(BreactRuntime *rt) {
    return drain_microtasks_ex(rt, NULL);
}

/* ---------- Buffer pool ownership state machine ---------- */

/*
 * CRITICAL: QuickJS-ng's JS_DetachArrayBuffer invokes abuf->realloc_func(rt, opaque, data, 0)
 * synchronously during detach (quickjs.c:60278-60306), and js_array_buffer_finalizer also
 * invokes realloc_func(..., 0) on GC reclamation.
 *
 * We distinguish intentional DetachingForCommit from ordinary GC reclamation / transfer(0):
 * - If state == BREACT_BUF_DETACHING_FOR_COMMIT: record detach_cb_seen = 1, keep backing
 *   memory intact, and leave ownership handoff to breact_js_commit_apply.
 * - If state == BREACT_BUF_JS_OWNED: GC/shutdown/transfer(0) reclaimed the JS ArrayBuffer
 *   without committing. Transition JsOwned -> Recycled and wake pool waiters. NEVER
 *   transfer ownership to UI or free backing memory here.
 */
static void *breact_ab_realloc(JSRuntime *qjs_rt, void *opaque, void *ptr, size_t size) {
    (void)qjs_rt;
    BreactBufSlot *slot = (BreactBufSlot *)opaque;
    if (!slot || !slot->rt) {
        return NULL;
    }
    if (size != 0u) {
        /* Pool buffers have fixed capacity and cannot be resized by JS. */
        return NULL;
    }

    BreactRuntime *rt = slot->rt;
    breact_mutex_lock(&rt->mu);
    if (ptr != slot->data) {
        rt->stats.total_invalid_state_events++;
    } else if (slot->state == BREACT_BUF_DETACHING_FOR_COMMIT) {
        slot->detach_cb_seen = 1u;
        rt->stats.total_detach_commits++;
    } else if (slot->state == BREACT_BUF_JS_OWNED) {
        slot->state = BREACT_BUF_RECYCLED;
        slot->pending_commit_bytes = 0u;
        rt->stats.total_gc_reclaims++;
        breact_cond_broadcast(&rt->pool_cv);
    } else {
        rt->stats.total_invalid_state_events++;
    }
    breact_mutex_unlock(&rt->mu);
    return NULL;
}

static JSValue js_breact_acquire_buffer(
    JSContext *ctx,
    JSValueConst this_val,
    int argc,
    JSValueConst *argv
) {
    (void)this_val;
    BreactRuntime *rt = (BreactRuntime *)JS_GetContextOpaque(ctx);
    uint32_t wait_ms = 0u;
    if (argc >= 1 && !JS_IsUndefined(argv[0]) && !JS_IsNull(argv[0])) {
        int32_t v = 0;
        if (JS_ToInt32(ctx, &v, argv[0]) != 0) {
            return JS_EXCEPTION;
        }
        if (v > 0) {
            wait_ms = (uint32_t)v;
        }
    }

    uint64_t deadline_ns = wait_ms > 0u ? (breact_now_ns() + (uint64_t)wait_ms * 1000000ULL) : 0u;
    BreactBufSlot *chosen = NULL;

    breact_mutex_lock(&rt->mu);
    for (;;) {
        for (uint32_t i = 0; i < BREACT_BUFFER_POOL_SIZE; i++) {
            if (rt->slots[i].state == BREACT_BUF_RECYCLED) {
                chosen = &rt->slots[i];
                break;
            }
        }
        if (chosen != NULL) {
            chosen->state = BREACT_BUF_JS_OWNED;
            chosen->generation++;
            chosen->detach_cb_seen = 0u;
            chosen->pending_commit_bytes = 0u;
            rt->stats.total_acquires++;
            break;
        }
        rt->stats.total_pool_exhausted++;
        if (wait_ms == 0u || rt->shutdown) {
            break;
        }
        uint64_t now = breact_now_ns();
        if (now >= deadline_ns) {
            break;
        }
        uint64_t rem_ms = (deadline_ns - now + 999999ULL) / 1000000ULL;
        if (rem_ms > 0xFFFFFFFFULL) {
            rem_ms = 0xFFFFFFFFULL;
        }
        breact_cond_timedwait_ms(&rt->pool_cv, &rt->mu, (uint32_t)rem_ms);
    }
    breact_mutex_unlock(&rt->mu);

    if (!chosen) {
        return JS_NULL;
    }

    JSValue ab = JS_NewArrayBuffer(
        ctx,
        chosen->data,
        chosen->capacity,
        0u,
        breact_ab_realloc,
        chosen,
        false
    );
    if (JS_IsException(ab)) {
        breact_mutex_lock(&rt->mu);
        if (chosen->state == BREACT_BUF_JS_OWNED) {
            chosen->state = BREACT_BUF_RECYCLED;
            breact_cond_broadcast(&rt->pool_cv);
        }
        breact_mutex_unlock(&rt->mu);
        return ab;
    }
    return ab;
}

static JSValue js_breact_commit_apply(
    JSContext *ctx,
    JSValueConst this_val,
    int argc,
    JSValueConst *argv
) {
    (void)this_val;
    BreactRuntime *rt = (BreactRuntime *)JS_GetContextOpaque(ctx);
    if (argc < 5) {
        return JS_ThrowTypeError(ctx, "__breact_commit_apply expects 5 arguments");
    }

    uint32_t root_id = 0;
    int64_t epoch_i64 = 0;
    int64_t commit_seq_i64 = 0;
    uint32_t byte_len = 0;
    if (JS_ToUint32(ctx, &root_id, argv[0]) != 0 ||
        JS_ToInt64(ctx, &epoch_i64, argv[1]) != 0 ||
        JS_ToInt64(ctx, &commit_seq_i64, argv[2]) != 0 ||
        JS_ToUint32(ctx, &byte_len, argv[4]) != 0) {
        return JS_EXCEPTION;
    }
    if (epoch_i64 < 0 || commit_seq_i64 < 0) {
        return JS_ThrowRangeError(ctx, "epoch and commit_seq must be non-negative");
    }

    if (!JS_IsArrayBuffer(argv[3])) {
        return JS_ThrowTypeError(ctx, "commit buffer must be an ArrayBuffer");
    }
    size_t ab_len = 0;
    uint8_t *ptr = JS_GetArrayBuffer(ctx, &ab_len, argv[3]);
    if (!ptr) {
        return JS_ThrowTypeError(ctx, "commit ArrayBuffer is already detached");
    }
    if (byte_len > ab_len) {
        return JS_ThrowRangeError(ctx, "byte_len exceeds ArrayBuffer capacity");
    }

    BreactBufSlot *slot = NULL;
    uint64_t gen = 0;

    breact_mutex_lock(&rt->mu);
    for (uint32_t i = 0; i < BREACT_BUFFER_POOL_SIZE; i++) {
        if (rt->slots[i].data == ptr) {
            slot = &rt->slots[i];
            break;
        }
    }
    if (!slot || slot->state != BREACT_BUF_JS_OWNED || byte_len > slot->capacity) {
        breact_mutex_unlock(&rt->mu);
        return JS_ThrowTypeError(ctx, "ArrayBuffer is not an active JsOwned pool buffer");
    }
    slot->state = BREACT_BUF_DETACHING_FOR_COMMIT;
    slot->detach_cb_seen = 0u;
    slot->pending_commit_bytes = byte_len;
    gen = slot->generation;
    breact_mutex_unlock(&rt->mu);

    /* Detach outside mutex: synchronously invokes breact_ab_realloc(..., 0). */
    JS_DetachArrayBuffer(ctx, argv[3]);

    breact_mutex_lock(&rt->mu);
    if (slot->state != BREACT_BUF_DETACHING_FOR_COMMIT || slot->detach_cb_seen != 1u) {
        rt->stats.total_invalid_state_events++;
        slot->state = BREACT_BUF_RECYCLED;
        slot->pending_commit_bytes = 0u;
        breact_cond_broadcast(&rt->pool_cv);
        breact_mutex_unlock(&rt->mu);
        return JS_ThrowInternalError(ctx, "buffer detach state invariant violated");
    }

    slot->state = BREACT_BUF_IN_FLIGHT_TO_UI;
    rt->stats.total_commits++;

    BreactEvent ev;
    memset(&ev, 0, sizeof(ev));
    ev.kind = BREACT_EV_APPLY_COMMIT;
    ev.root_id = root_id;
    ev.epoch = (uint64_t)epoch_i64;
    ev.commit_seq = (uint64_t)commit_seq_i64;
    ev.slot_id = slot->slot_id;
    ev.generation = gen;
    ev.byte_len = byte_len;
    push_ui_event_locked(rt, &ev, NULL, 0u);
    breact_mutex_unlock(&rt->mu);

    return JS_NewInt64(ctx, (int64_t)slot->slot_id);
}

static JSValue js_breact_authorize_present(
    JSContext *ctx,
    JSValueConst this_val,
    int argc,
    JSValueConst *argv
) {
    (void)this_val;
    BreactRuntime *rt = (BreactRuntime *)JS_GetContextOpaque(ctx);
    if (argc < 3) {
        return JS_ThrowTypeError(ctx, "__breact_authorize_present expects 3 arguments");
    }
    uint32_t root_id = 0;
    int64_t epoch_i64 = 0;
    int64_t commit_seq_i64 = 0;
    if (JS_ToUint32(ctx, &root_id, argv[0]) != 0 ||
        JS_ToInt64(ctx, &epoch_i64, argv[1]) != 0 ||
        JS_ToInt64(ctx, &commit_seq_i64, argv[2]) != 0) {
        return JS_EXCEPTION;
    }

    BreactEvent ev;
    memset(&ev, 0, sizeof(ev));
    ev.kind = BREACT_EV_PRESENT_AUTH;
    ev.root_id = root_id;
    ev.epoch = epoch_i64 > 0 ? (uint64_t)epoch_i64 : 0u;
    ev.commit_seq = commit_seq_i64 > 0 ? (uint64_t)commit_seq_i64 : 0u;
    push_ui_event(rt, &ev, NULL, 0u);
    return JS_UNDEFINED;
}

static JSValue make_measure_result(JSContext *ctx, uint32_t status, const BreactMetrics *m) {
    JSValue obj = JS_NewObject(ctx);
    if (JS_IsException(obj)) {
        return obj;
    }
    JS_SetPropertyStr(ctx, obj, "status", JS_NewUint32(ctx, status));
    JS_SetPropertyStr(ctx, obj, "ok", JS_NewBool(ctx, status == BREACT_MEASURE_OK));
    JS_SetPropertyStr(ctx, obj, "closed", JS_NewBool(ctx, status == BREACT_MEASURE_CLOSED));
    JS_SetPropertyStr(ctx, obj, "cancelled", JS_NewBool(ctx, status != BREACT_MEASURE_OK));
    JS_SetPropertyStr(ctx, obj, "x", JS_NewFloat64(ctx, m ? (double)m->x : 0.0));
    JS_SetPropertyStr(ctx, obj, "y", JS_NewFloat64(ctx, m ? (double)m->y : 0.0));
    JS_SetPropertyStr(ctx, obj, "width", JS_NewFloat64(ctx, m ? (double)m->width : 0.0));
    JS_SetPropertyStr(ctx, obj, "height", JS_NewFloat64(ctx, m ? (double)m->height : 0.0));
    return obj;
}

/*
 * One-way blocking Measure(root, epoch, commit_seq, node_id):
 * Blocks strictly on measure_cv WITHOUT reentrantly executing QuickJS jobs or macrotasks.
 */
static JSValue js_breact_measure_sync(
    JSContext *ctx,
    JSValueConst this_val,
    int argc,
    JSValueConst *argv
) {
    (void)this_val;
    BreactRuntime *rt = (BreactRuntime *)JS_GetContextOpaque(ctx);
    if (argc < 4) {
        return JS_ThrowTypeError(ctx, "__breact_measure_sync expects 4 arguments");
    }

    uint32_t root_id = 0;
    int64_t epoch_i64 = 0;
    int64_t commit_seq_i64 = 0;
    uint32_t node_id = 0;
    if (JS_ToUint32(ctx, &root_id, argv[0]) != 0 ||
        JS_ToInt64(ctx, &epoch_i64, argv[1]) != 0 ||
        JS_ToInt64(ctx, &commit_seq_i64, argv[2]) != 0 ||
        JS_ToUint32(ctx, &node_id, argv[3]) != 0) {
        return JS_EXCEPTION;
    }

    uint64_t epoch = epoch_i64 > 0 ? (uint64_t)epoch_i64 : 0u;
    uint64_t commit_seq = commit_seq_i64 > 0 ? (uint64_t)commit_seq_i64 : 0u;

    BreactMetrics out_metrics;
    memset(&out_metrics, 0, sizeof(out_metrics));
    uint32_t out_status = BREACT_MEASURE_CLOSED;

    breact_mutex_lock(&rt->mu);
    rt->stats.total_measures_requested++;
    if (rt->shutdown || is_root_cancelled_locked(rt, root_id, epoch)) {
        rt->stats.total_measures_cancelled++;
        breact_mutex_unlock(&rt->mu);
        return make_measure_result(ctx, BREACT_MEASURE_CLOSED, &out_metrics);
    }

    uint64_t req_id = ++rt->next_measure_id;
    memset(&rt->pending_measure, 0, sizeof(rt->pending_measure));
    rt->pending_measure.active = 1;
    rt->pending_measure.done = 0;
    rt->pending_measure.request_id = req_id;
    rt->pending_measure.root_id = root_id;
    rt->pending_measure.epoch = epoch;
    rt->pending_measure.commit_seq = commit_seq;
    rt->pending_measure.node_id = node_id;
    rt->pending_measure.reply_status = BREACT_MEASURE_CLOSED;

    BreactEvent ev;
    memset(&ev, 0, sizeof(ev));
    ev.kind = BREACT_EV_MEASURE_REQUEST;
    ev.root_id = root_id;
    ev.epoch = epoch;
    ev.commit_seq = commit_seq;
    ev.request_id = req_id;
    ev.node_id = node_id;
    push_ui_event_locked(rt, &ev, NULL, 0u);

    while (!rt->pending_measure.done && !rt->shutdown) {
        breact_cond_wait(&rt->measure_cv, &rt->mu);
    }

    if (rt->pending_measure.done) {
        out_status = rt->pending_measure.reply_status;
        out_metrics = rt->pending_measure.metrics;
    } else {
        out_status = BREACT_MEASURE_CLOSED;
        rt->stats.total_measures_cancelled++;
    }
    rt->pending_measure.active = 0;
    rt->pending_measure.done = 0;
    breact_mutex_unlock(&rt->mu);

    return make_measure_result(ctx, out_status, &out_metrics);
}

static JSValue js_breact_set_message_handler(
    JSContext *ctx,
    JSValueConst this_val,
    int argc,
    JSValueConst *argv
) {
    (void)this_val;
    BreactRuntime *rt = (BreactRuntime *)JS_GetContextOpaque(ctx);
    JS_FreeValue(ctx, rt->msg_handler);
    if (argc >= 1 && JS_IsFunction(ctx, argv[0])) {
        rt->msg_handler = JS_DupValue(ctx, argv[0]);
    } else {
        rt->msg_handler = JS_UNDEFINED;
    }
    return JS_UNDEFINED;
}

static JSValue js_breact_emit_trace(
    JSContext *ctx,
    JSValueConst this_val,
    int argc,
    JSValueConst *argv
) {
    (void)this_val;
    BreactRuntime *rt = (BreactRuntime *)JS_GetContextOpaque(ctx);
    if (argc < 1) {
        return JS_UNDEFINED;
    }
    size_t len = 0;
    const char *tag = JS_ToCStringLen(ctx, &len, argv[0]);
    if (!tag) {
        return JS_EXCEPTION;
    }
    uint32_t root_id = 0;
    int64_t epoch = 0;
    int64_t seq = 0;
    if (argc >= 2) {
        JS_ToUint32(ctx, &root_id, argv[1]);
    }
    if (argc >= 3) {
        JS_ToInt64(ctx, &epoch, argv[2]);
    }
    if (argc >= 4) {
        JS_ToInt64(ctx, &seq, argv[3]);
    }

    BreactEvent ev;
    memset(&ev, 0, sizeof(ev));
    ev.kind = BREACT_EV_TRACE;
    ev.root_id = root_id;
    ev.epoch = epoch > 0 ? (uint64_t)epoch : 0u;
    ev.commit_seq = seq > 0 ? (uint64_t)seq : 0u;
    push_ui_event(rt, &ev, (const uint8_t *)tag, len);
    JS_FreeCString(ctx, tag);
    return JS_UNDEFINED;
}

static JSValue js_breact_version(
    JSContext *ctx,
    JSValueConst this_val,
    int argc,
    JSValueConst *argv
) {
    (void)this_val; (void)argc; (void)argv;
    char ver[32];
    snprintf(ver, sizeof(ver), "%d.%d.%d", QJS_VERSION_MAJOR, QJS_VERSION_MINOR, QJS_VERSION_PATCH);
    return JS_NewString(ctx, ver);
}

static JSValue js_breact_run_gc_native(
    JSContext *ctx,
    JSValueConst this_val,
    int argc,
    JSValueConst *argv
) {
    (void)this_val; (void)argc; (void)argv;
    BreactRuntime *rt = (BreactRuntime *)JS_GetContextOpaque(ctx);
    JS_RunGC(rt->qjs_rt);
    refresh_qjs_mem_stats(rt);
    return JS_UNDEFINED;
}

/* ---------- Host Event Loop JS Bindings ---------- */

static JSValue js_performance_now(
    JSContext *ctx,
    JSValueConst this_val,
    int argc,
    JSValueConst *argv
) {
    (void)this_val; (void)argc; (void)argv;
    BreactRuntime *rt = (BreactRuntime *)JS_GetContextOpaque(ctx);
    uint64_t now = breact_now_ns();
    double ms = (now >= rt->start_ns) ? ((double)(now - rt->start_ns) / 1000000.0) : 0.0;
    return JS_NewFloat64(ctx, ms);
}

static JSValue microtask_trampoline(JSContext *ctx, int argc, JSValueConst *argv) {
    if (argc < 1 || !JS_IsFunction(ctx, argv[0])) {
        return JS_UNDEFINED;
    }
    return JS_Call(ctx, argv[0], JS_UNDEFINED, 0, NULL);
}

static JSValue js_queue_microtask(
    JSContext *ctx,
    JSValueConst this_val,
    int argc,
    JSValueConst *argv
) {
    (void)this_val;
    if (argc < 1 || !JS_IsFunction(ctx, argv[0])) {
        return JS_ThrowTypeError(ctx, "queueMicrotask expects a function");
    }
    if (JS_EnqueueJob(ctx, microtask_trampoline, 1, &argv[0]) < 0) {
        return JS_ThrowOutOfMemory(ctx);
    }
    return JS_UNDEFINED;
}

/* True host macrotask queue entry for MessageChannel (never shimmed with queueMicrotask). */
static JSValue js_breact_enqueue_port_msg(
    JSContext *ctx,
    JSValueConst this_val,
    int argc,
    JSValueConst *argv
) {
    (void)this_val;
    BreactRuntime *rt = (BreactRuntime *)JS_GetContextOpaque(ctx);
    if (argc < 1 || !JS_IsObject(argv[0])) {
        return JS_UNDEFINED;
    }
    BreactMacroNode *node = (BreactMacroNode *)calloc(1, sizeof(BreactMacroNode));
    if (!node) {
        return JS_ThrowOutOfMemory(ctx);
    }
    node->port = JS_DupValue(ctx, argv[0]);
    node->data = (argc >= 2) ? JS_DupValue(ctx, argv[1]) : JS_UNDEFINED;
    if (rt->macro_tail) {
        rt->macro_tail->next = node;
    } else {
        rt->macro_head = node;
    }
    rt->macro_tail = node;
    return JS_UNDEFINED;
}

static JSValue js_set_timeout(
    JSContext *ctx,
    JSValueConst this_val,
    int argc,
    JSValueConst *argv
) {
    (void)this_val;
    BreactRuntime *rt = (BreactRuntime *)JS_GetContextOpaque(ctx);
    if (argc < 1 || !JS_IsFunction(ctx, argv[0])) {
        return JS_ThrowTypeError(ctx, "setTimeout expects a callback function");
    }
    double delay_ms = 0.0;
    if (argc >= 2 && !JS_IsUndefined(argv[1]) && !JS_IsNull(argv[1])) {
        if (JS_ToFloat64(ctx, &delay_ms, argv[1]) != 0) {
            return JS_EXCEPTION;
        }
        if (isnan(delay_ms) || delay_ms < 0.0) {
            delay_ms = 0.0;
        }
    }

    BreactTimerNode *t = (BreactTimerNode *)calloc(1, sizeof(BreactTimerNode));
    if (!t) {
        return JS_ThrowOutOfMemory(ctx);
    }
    t->id = ++rt->next_timer_id;
    t->due_ns = breact_now_ns() + (uint64_t)(delay_ms * 1000000.0);
    t->callback = JS_DupValue(ctx, argv[0]);
    if (argc > 2) {
        t->argc = argc - 2;
        t->argv = (JSValue *)malloc((size_t)t->argc * sizeof(JSValue));
        if (!t->argv) {
            JS_FreeValue(ctx, t->callback);
            free(t);
            return JS_ThrowOutOfMemory(ctx);
        }
        for (int i = 0; i < t->argc; i++) {
            t->argv[i] = JS_DupValue(ctx, argv[i + 2]);
        }
    }

    /* Insert sorted by due_ns (stable FIFO for equal deadlines). */
    BreactTimerNode **cur = &rt->timers;
    while (*cur && (*cur)->due_ns <= t->due_ns) {
        cur = &(*cur)->next;
    }
    t->next = *cur;
    *cur = t;

    return JS_NewInt64(ctx, (int64_t)t->id);
}

static JSValue js_clear_timeout(
    JSContext *ctx,
    JSValueConst this_val,
    int argc,
    JSValueConst *argv
) {
    (void)this_val;
    BreactRuntime *rt = (BreactRuntime *)JS_GetContextOpaque(ctx);
    if (argc < 1 || JS_IsUndefined(argv[0]) || JS_IsNull(argv[0])) {
        return JS_UNDEFINED;
    }
    int64_t id = 0;
    if (JS_ToInt64(ctx, &id, argv[0]) != 0 || id <= 0) {
        return JS_UNDEFINED;
    }
    BreactTimerNode **cur = &rt->timers;
    while (*cur) {
        if ((*cur)->id == (uint64_t)id) {
            BreactTimerNode *rem = *cur;
            *cur = rem->next;
            JS_FreeValue(ctx, rem->callback);
            for (int i = 0; i < rem->argc; i++) {
                JS_FreeValue(ctx, rem->argv[i]);
            }
            free(rem->argv);
            free(rem);
            break;
        }
        cur = &(*cur)->next;
    }
    return JS_UNDEFINED;
}

static JSValue js_request_animation_frame(
    JSContext *ctx,
    JSValueConst this_val,
    int argc,
    JSValueConst *argv
) {
    (void)this_val;
    BreactRuntime *rt = (BreactRuntime *)JS_GetContextOpaque(ctx);
    if (argc < 1 || !JS_IsFunction(ctx, argv[0])) {
        return JS_ThrowTypeError(ctx, "requestAnimationFrame expects a function");
    }
    BreactRafNode *r = (BreactRafNode *)calloc(1, sizeof(BreactRafNode));
    if (!r) {
        return JS_ThrowOutOfMemory(ctx);
    }
    r->id = ++rt->next_raf_id;
    r->callback = JS_DupValue(ctx, argv[0]);
    if (rt->raf_tail) {
        rt->raf_tail->next = r;
    } else {
        rt->raf_head = r;
        if (rt->raf_interval_ms != BREACT_RAF_MANUAL_ONLY) {
            rt->next_auto_raf_ns = breact_now_ns() + (uint64_t)rt->raf_interval_ms * 1000000ULL;
        }
    }
    rt->raf_tail = r;
    return JS_NewInt64(ctx, (int64_t)r->id);
}

static JSValue js_cancel_animation_frame(
    JSContext *ctx,
    JSValueConst this_val,
    int argc,
    JSValueConst *argv
) {
    (void)this_val;
    BreactRuntime *rt = (BreactRuntime *)JS_GetContextOpaque(ctx);
    if (argc < 1 || JS_IsUndefined(argv[0]) || JS_IsNull(argv[0])) {
        return JS_UNDEFINED;
    }
    int64_t id = 0;
    if (JS_ToInt64(ctx, &id, argv[0]) != 0 || id <= 0) {
        return JS_UNDEFINED;
    }
    BreactRafNode *prev = NULL;
    BreactRafNode *cur = rt->raf_head;
    while (cur) {
        if (cur->id == (uint64_t)id) {
            if (prev) {
                prev->next = cur->next;
            } else {
                rt->raf_head = cur->next;
            }
            if (rt->raf_tail == cur) {
                rt->raf_tail = prev;
            }
            JS_FreeValue(ctx, cur->callback);
            free(cur);
            return JS_UNDEFINED;
        }
        prev = cur;
        cur = cur->next;
    }
    /* Also cancel callbacks still pending in the currently executing rAF frame batch. */
    prev = NULL;
    cur = rt->raf_active_head;
    while (cur) {
        if (cur->id == (uint64_t)id) {
            if (prev) {
                prev->next = cur->next;
            } else {
                rt->raf_active_head = cur->next;
            }
            JS_FreeValue(ctx, cur->callback);
            free(cur);
            return JS_UNDEFINED;
        }
        prev = cur;
        cur = cur->next;
    }
    return JS_UNDEFINED;
}

static JSValue js_console_emit(
    JSContext *ctx,
    JSValueConst this_val,
    int argc,
    JSValueConst *argv,
    int magic
) {
    (void)this_val;
    BreactRuntime *rt = (BreactRuntime *)JS_GetContextOpaque(ctx);

    size_t cap = 128u;
    size_t len = 0u;
    char *buf = (char *)malloc(cap);
    if (!buf) {
        return JS_ThrowOutOfMemory(ctx);
    }

    for (int i = 0; i < argc; i++) {
        size_t slen = 0;
        const char *s = JS_ToCStringLen(ctx, &slen, argv[i]);
        if (!s) {
            free(buf);
            return JS_EXCEPTION;
        }
        size_t need = len + slen + (i > 0 ? 1u : 0u) + 1u;
        if (need > cap) {
            while (cap < need) {
                cap *= 2u;
            }
            char *nb = (char *)realloc(buf, cap);
            if (!nb) {
                JS_FreeCString(ctx, s);
                free(buf);
                return JS_ThrowOutOfMemory(ctx);
            }
            buf = nb;
        }
        if (i > 0) {
            buf[len++] = ' ';
        }
        memcpy(buf + len, s, slen);
        len += slen;
        JS_FreeCString(ctx, s);
    }
    buf[len] = '\0';

    BreactEvent ev;
    memset(&ev, 0, sizeof(ev));
    ev.kind = BREACT_EV_CONSOLE;
    ev.commit_seq = (uint64_t)magic;
    push_ui_event(rt, &ev, (const uint8_t *)buf, len);
    free(buf);
    return JS_UNDEFINED;
}

static const char *BREACT_HOST_BOOTSTRAP_JS =
    "(function(g) {\n"
    "  'use strict';\n"
    "  function MessagePort() {\n"
    "    this._peer = null;\n"
    "    this._closed = false;\n"
    "    this.onmessage = null;\n"
    "    this._listeners = [];\n"
    "  }\n"
    "  MessagePort.prototype.postMessage = function(data) {\n"
    "    if (this._closed || !this._peer || this._peer._closed) return;\n"
    "    g.__breact_enqueue_port_msg(this._peer, data);\n"
    "  };\n"
    "  MessagePort.prototype.start = function() {};\n"
    "  MessagePort.prototype.close = function() {\n"
    "    this._closed = true;\n"
    "    this._peer = null;\n"
    "    this.onmessage = null;\n"
    "    this._listeners.length = 0;\n"
    "  };\n"
    "  MessagePort.prototype.addEventListener = function(type, fn) {\n"
    "    if (type === 'message' && typeof fn === 'function') this._listeners.push(fn);\n"
    "  };\n"
    "  MessagePort.prototype.removeEventListener = function(type, fn) {\n"
    "    if (type !== 'message') return;\n"
    "    var idx = this._listeners.indexOf(fn);\n"
    "    if (idx >= 0) this._listeners.splice(idx, 1);\n"
    "  };\n"
    "  MessagePort.prototype._dispatch = function(data) {\n"
    "    if (this._closed) return;\n"
    "    var ev = { type: 'message', data: data, target: this };\n"
    "    if (typeof this.onmessage === 'function') this.onmessage(ev);\n"
    "    var ls = this._listeners.slice();\n"
    "    for (var i = 0; i < ls.length; i++) ls[i].call(this, ev);\n"
    "  };\n"
    "  function MessageChannel() {\n"
    "    this.port1 = new MessagePort();\n"
    "    this.port2 = new MessagePort();\n"
    "    this.port1._peer = this.port2;\n"
    "    this.port2._peer = this.port1;\n"
    "  }\n"
    "  g.MessagePort = MessagePort;\n"
    "  g.MessageChannel = MessageChannel;\n"
    "  if (typeof g.process === 'undefined') {\n"
    "    g.process = { env: { NODE_ENV: 'production' } };\n"
    "  }\n"
    "})(globalThis);\n";

static int install_host_globals(BreactRuntime *rt, JSContext *ctx) {
    JSValue global = JS_GetGlobalObject(ctx);

    JS_SetPropertyStr(ctx, global, "__breact_acquire_buffer",
                      JS_NewCFunction(ctx, js_breact_acquire_buffer, "__breact_acquire_buffer", 1));
    JS_SetPropertyStr(ctx, global, "__breact_commit_apply",
                      JS_NewCFunction(ctx, js_breact_commit_apply, "__breact_commit_apply", 5));
    JS_SetPropertyStr(ctx, global, "__breact_authorize_present",
                      JS_NewCFunction(ctx, js_breact_authorize_present, "__breact_authorize_present", 3));
    JS_SetPropertyStr(ctx, global, "__breact_measure_sync",
                      JS_NewCFunction(ctx, js_breact_measure_sync, "__breact_measure_sync", 4));
    JS_SetPropertyStr(ctx, global, "__breact_set_message_handler",
                      JS_NewCFunction(ctx, js_breact_set_message_handler, "__breact_set_message_handler", 1));
    JS_SetPropertyStr(ctx, global, "__breact_emit_trace",
                      JS_NewCFunction(ctx, js_breact_emit_trace, "__breact_emit_trace", 4));
    JS_SetPropertyStr(ctx, global, "__breact_version",
                      JS_NewCFunction(ctx, js_breact_version, "__breact_version", 0));
    JS_SetPropertyStr(ctx, global, "__breact_run_gc",
                      JS_NewCFunction(ctx, js_breact_run_gc_native, "__breact_run_gc", 0));
    JS_SetPropertyStr(ctx, global, "__breact_enqueue_port_msg",
                      JS_NewCFunction(ctx, js_breact_enqueue_port_msg, "__breact_enqueue_port_msg", 2));

    JS_SetPropertyStr(ctx, global, "queueMicrotask",
                      JS_NewCFunction(ctx, js_queue_microtask, "queueMicrotask", 1));
    JS_SetPropertyStr(ctx, global, "setTimeout",
                      JS_NewCFunction(ctx, js_set_timeout, "setTimeout", 2));
    JS_SetPropertyStr(ctx, global, "clearTimeout",
                      JS_NewCFunction(ctx, js_clear_timeout, "clearTimeout", 1));
    JS_SetPropertyStr(ctx, global, "requestAnimationFrame",
                      JS_NewCFunction(ctx, js_request_animation_frame, "requestAnimationFrame", 1));
    JS_SetPropertyStr(ctx, global, "cancelAnimationFrame",
                      JS_NewCFunction(ctx, js_cancel_animation_frame, "cancelAnimationFrame", 1));

    JSValue perf = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, perf, "now", JS_NewCFunction(ctx, js_performance_now, "now", 0));
    JS_SetPropertyStr(ctx, global, "performance", perf);

    JSValue con = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, con, "log",
                      JS_NewCFunctionMagic(ctx, js_console_emit, "log", 1, JS_CFUNC_generic_magic, BREACT_CONSOLE_LOG));
    JS_SetPropertyStr(ctx, con, "info",
                      JS_NewCFunctionMagic(ctx, js_console_emit, "info", 1, JS_CFUNC_generic_magic, BREACT_CONSOLE_LOG));
    JS_SetPropertyStr(ctx, con, "warn",
                      JS_NewCFunctionMagic(ctx, js_console_emit, "warn", 1, JS_CFUNC_generic_magic, BREACT_CONSOLE_WARN));
    JS_SetPropertyStr(ctx, con, "error",
                      JS_NewCFunctionMagic(ctx, js_console_emit, "error", 1, JS_CFUNC_generic_magic, BREACT_CONSOLE_ERROR));
    JS_SetPropertyStr(ctx, global, "console", con);

    JS_FreeValue(ctx, global);

    JSValue boot = JS_Eval(
        ctx,
        BREACT_HOST_BOOTSTRAP_JS,
        strlen(BREACT_HOST_BOOTSTRAP_JS),
        "<breact-bootstrap>",
        JS_EVAL_TYPE_GLOBAL
    );
    if (JS_IsException(boot)) {
        emit_async_exception(rt, ctx);
        return -1;
    }
    JS_FreeValue(ctx, boot);
    return 0;
}

/* ---------- JS-thread command execution & event loop ---------- */

static void sync_reply_free(BreactSyncReply *reply) {
    if (!reply) {
        return;
    }
    free(reply->out_bytes);
    breact_cond_destroy(&reply->done_cv);
    free(reply);
}

static void complete_sync_reply(
    BreactRuntime *rt,
    BreactSyncReply *reply,
    int32_t status,
    uint8_t *bytes,
    size_t len
) {
    if (!reply) {
        free(bytes);
        return;
    }
    breact_mutex_lock(&rt->mu);
    if (reply->abandoned) {
        free(bytes);
    } else {
        reply->status = status;
        reply->out_bytes = bytes;
        reply->out_len = len;
        reply->done = 1;
        breact_cond_signal(&reply->done_cv);
    }
    reply->refcount--;
    int should_free = (reply->refcount == 0);
    breact_mutex_unlock(&rt->mu);
    if (should_free) {
        sync_reply_free(reply);
    }
}

/* Returns 0 on success, -1 if JS_ToCStringLen threw a JS exception, -2 on OOM. */
static int stringify_result(JSContext *ctx, JSValue val, uint8_t **out_bytes, size_t *out_len) {
    *out_bytes = NULL;
    *out_len = 0u;
    if (JS_IsUndefined(val)) {
        return 0;
    }
    size_t slen = 0;
    const char *s = JS_ToCStringLen(ctx, &slen, val);
    if (!s) {
        return -1;
    }
    if (slen > 0) {
        uint8_t *copy = (uint8_t *)malloc(slen);
        if (!copy) {
            JS_FreeCString(ctx, s);
            return -2;
        }
        memcpy(copy, s, slen);
        *out_bytes = copy;
        *out_len = slen;
    }
    JS_FreeCString(ctx, s);
    return 0;
}

static void run_raf_batch(BreactRuntime *rt, double timestamp_ms) {
    BreactRafNode *incoming = rt->raf_head;
    rt->raf_head = NULL;
    rt->raf_tail = NULL;
    rt->next_auto_raf_ns = 0u;

    if (!rt->raf_active_head) {
        rt->raf_active_head = incoming;
    } else if (incoming) {
        BreactRafNode *tail = rt->raf_active_head;
        while (tail->next) {
            tail = tail->next;
        }
        tail->next = incoming;
    }

    while (rt->raf_active_head) {
        breact_mutex_lock(&rt->mu);
        int stop = rt->shutdown;
        breact_mutex_unlock(&rt->mu);
        if (stop) {
            break;
        }

        BreactRafNode *cur = rt->raf_active_head;
        rt->raf_active_head = cur->next;
        cur->next = NULL;

        JSValue arg = JS_NewFloat64(rt->qjs_ctx, timestamp_ms);
        JSValue res = JS_Call(rt->qjs_ctx, cur->callback, JS_UNDEFINED, 1, &arg);
        JS_FreeValue(rt->qjs_ctx, arg);
        if (JS_IsException(res)) {
            emit_async_exception(rt, rt->qjs_ctx);
        } else {
            JS_FreeValue(rt->qjs_ctx, res);
        }
        JS_FreeValue(rt->qjs_ctx, cur->callback);
        free(cur);

        breact_mutex_lock(&rt->mu);
        rt->stats.total_macrotasks_run++;
        breact_mutex_unlock(&rt->mu);

        if (drain_microtasks(rt) == BREACT_DRAIN_SHUTDOWN) {
            break;
        }
    }
}

static void exec_cmd(BreactRuntime *rt, BreactCmdNode *cmd) {
    JSContext *ctx = rt->qjs_ctx;

    switch (cmd->kind) {
    case CMD_EVAL_SCRIPT: {
        const char *fname = cmd->filename ? cmd->filename : "<eval>";
        JSValue res = JS_Eval(
            ctx,
            (const char *)(cmd->data ? cmd->data : (const uint8_t *)""),
            cmd->data_len,
            fname,
            JS_EVAL_TYPE_GLOBAL
        );
        if (JS_IsException(res)) {
            size_t elen = 0;
            char *err = format_js_exception(ctx, &elen);
            drain_microtasks(rt);
            refresh_qjs_mem_stats(rt);
            complete_sync_reply(rt, cmd->reply, BREACT_ERR_JS_EXCEPTION, (uint8_t *)err, elen);
        } else {
            uint8_t *out = NULL;
            size_t out_len = 0;
            int s_rc = stringify_result(ctx, res, &out, &out_len);
            JS_FreeValue(ctx, res);
            if (s_rc == -1) {
                size_t elen = 0;
                char *err = format_js_exception(ctx, &elen);
                drain_microtasks(rt);
                refresh_qjs_mem_stats(rt);
                complete_sync_reply(rt, cmd->reply, BREACT_ERR_JS_EXCEPTION, (uint8_t *)err, elen);
            } else if (s_rc == -2) {
                drain_microtasks(rt);
                refresh_qjs_mem_stats(rt);
                complete_sync_reply(rt, cmd->reply, BREACT_ERR_OOM, NULL, 0u);
            } else {
                drain_microtasks(rt);
                refresh_qjs_mem_stats(rt);
                complete_sync_reply(rt, cmd->reply, BREACT_OK, out, out_len);
            }
        }
        break;
    }

    case CMD_COMPILE_BYTECODE: {
        const char *fname = cmd->filename ? cmd->filename : "<compile>";
        JSValue fn_obj = JS_Eval(
            ctx,
            (const char *)(cmd->data ? cmd->data : (const uint8_t *)""),
            cmd->data_len,
            fname,
            JS_EVAL_TYPE_GLOBAL | JS_EVAL_FLAG_COMPILE_ONLY
        );
        if (JS_IsException(fn_obj)) {
            size_t elen = 0;
            char *err = format_js_exception(ctx, &elen);
            complete_sync_reply(rt, cmd->reply, BREACT_ERR_JS_EXCEPTION, (uint8_t *)err, elen);
            break;
        }
        size_t bc_len = 0;
        uint8_t *bc = JS_WriteObject(
            ctx,
            &bc_len,
            fn_obj,
            JS_WRITE_OBJ_BYTECODE | JS_WRITE_OBJ_STRIP_SOURCE
        );
        JS_FreeValue(ctx, fn_obj);
        if (!bc || bc_len > 0xFFFFFFFFu) {
            if (bc) {
                js_free(ctx, bc);
            }
            complete_sync_reply(rt, cmd->reply, BREACT_ERR_OOM, NULL, 0u);
            break;
        }
        size_t total_len = BREACT_BC_HEADER_LEN + bc_len;
        uint8_t *wrapped = (uint8_t *)malloc(total_len);
        if (!wrapped) {
            js_free(ctx, bc);
            complete_sync_reply(rt, cmd->reply, BREACT_ERR_OOM, NULL, 0u);
            break;
        }
        wrapped[0] = 'B';
        wrapped[1] = 'R';
        wrapped[2] = 'B';
        wrapped[3] = 'C';
        wrapped[4] = BREACT_BC_FORMAT_VERSION;
        wrapped[5] = (uint8_t)QJS_VERSION_MAJOR;
        wrapped[6] = (uint8_t)QJS_VERSION_MINOR;
        wrapped[7] = (uint8_t)QJS_VERSION_PATCH;
        wrapped[8] = breact_arch_tag();
        wrapped[9] = BREACT_BC_FLAG_TRUSTED;
        wrapped[10] = 0u;
        wrapped[11] = 0u;
        write_u32_le(wrapped + 12u, (uint32_t)bc_len);
        write_u32_le(wrapped + 16u, breact_fnv1a32(bc, bc_len));
        memcpy(wrapped + BREACT_BC_HEADER_LEN, bc, bc_len);
        js_free(ctx, bc);
        refresh_qjs_mem_stats(rt);
        complete_sync_reply(rt, cmd->reply, BREACT_OK, wrapped, total_len);
        break;
    }

    case CMD_EVAL_BYTECODE: {
        if (!cmd->data || cmd->data_len < BREACT_BC_HEADER_LEN) {
            complete_sync_reply(rt, cmd->reply, BREACT_ERR_BYTECODE_INVALID, NULL, 0u);
            break;
        }
        const uint8_t *h = cmd->data;
        if (h[0] != 'B' || h[1] != 'R' || h[2] != 'B' || h[3] != 'C' ||
            h[4] != BREACT_BC_FORMAT_VERSION) {
            complete_sync_reply(rt, cmd->reply, BREACT_ERR_BYTECODE_INVALID, NULL, 0u);
            break;
        }
        if (h[5] != (uint8_t)QJS_VERSION_MAJOR ||
            h[6] != (uint8_t)QJS_VERSION_MINOR ||
            h[7] != (uint8_t)QJS_VERSION_PATCH) {
            complete_sync_reply(rt, cmd->reply, BREACT_ERR_BYTECODE_VERSION, NULL, 0u);
            break;
        }
        if (h[8] != breact_arch_tag() || h[9] != BREACT_BC_FLAG_TRUSTED) {
            complete_sync_reply(rt, cmd->reply, BREACT_ERR_BYTECODE_INVALID, NULL, 0u);
            break;
        }
        uint32_t payload_len = read_u32_le(h + 12u);
        uint32_t expected_crc = read_u32_le(h + 16u);
        if ((size_t)payload_len != cmd->data_len - BREACT_BC_HEADER_LEN) {
            complete_sync_reply(rt, cmd->reply, BREACT_ERR_BYTECODE_INVALID, NULL, 0u);
            break;
        }
        const uint8_t *payload = cmd->data + BREACT_BC_HEADER_LEN;
        if (breact_fnv1a32(payload, payload_len) != expected_crc) {
            complete_sync_reply(rt, cmd->reply, BREACT_ERR_BYTECODE_INVALID, NULL, 0u);
            break;
        }

        JSValue obj = JS_ReadObject(ctx, payload, payload_len, JS_READ_OBJ_BYTECODE);
        if (JS_IsException(obj)) {
            size_t elen = 0;
            char *err = format_js_exception(ctx, &elen);
            complete_sync_reply(rt, cmd->reply, BREACT_ERR_JS_EXCEPTION, (uint8_t *)err, elen);
            break;
        }
        JSValue res = JS_EvalFunction(ctx, obj);
        if (JS_IsException(res)) {
            size_t elen = 0;
            char *err = format_js_exception(ctx, &elen);
            drain_microtasks(rt);
            refresh_qjs_mem_stats(rt);
            complete_sync_reply(rt, cmd->reply, BREACT_ERR_JS_EXCEPTION, (uint8_t *)err, elen);
        } else {
            uint8_t *out = NULL;
            size_t out_len = 0;
            int s_rc = stringify_result(ctx, res, &out, &out_len);
            JS_FreeValue(ctx, res);
            if (s_rc == -1) {
                size_t elen = 0;
                char *err = format_js_exception(ctx, &elen);
                drain_microtasks(rt);
                refresh_qjs_mem_stats(rt);
                complete_sync_reply(rt, cmd->reply, BREACT_ERR_JS_EXCEPTION, (uint8_t *)err, elen);
            } else if (s_rc == -2) {
                drain_microtasks(rt);
                refresh_qjs_mem_stats(rt);
                complete_sync_reply(rt, cmd->reply, BREACT_ERR_OOM, NULL, 0u);
            } else {
                drain_microtasks(rt);
                refresh_qjs_mem_stats(rt);
                complete_sync_reply(rt, cmd->reply, BREACT_OK, out, out_len);
            }
        }
        break;
    }

    case CMD_POST_MESSAGE: {
        if (JS_IsFunction(ctx, rt->msg_handler)) {
            JSValue args[5];
            args[0] = JS_NewUint32(ctx, cmd->msg_kind);
            args[1] = JS_NewUint32(ctx, cmd->root_id);
            args[2] = JS_NewInt64(ctx, (int64_t)cmd->epoch);
            args[3] = JS_NewInt64(ctx, (int64_t)cmd->seq);
            if (cmd->data && cmd->data_len > 0) {
                args[4] = JS_NewUint8ArrayCopy(ctx, cmd->data, cmd->data_len);
            } else {
                args[4] = JS_NewUint8ArrayCopy(ctx, (const uint8_t *)"", 0u);
            }
            JSValue res = JS_Call(ctx, rt->msg_handler, JS_UNDEFINED, 5, args);
            for (int i = 0; i < 5; i++) {
                JS_FreeValue(ctx, args[i]);
            }
            if (JS_IsException(res)) {
                emit_async_exception(rt, ctx);
            } else {
                JS_FreeValue(ctx, res);
            }
            breact_mutex_lock(&rt->mu);
            rt->stats.total_macrotasks_run++;
            breact_mutex_unlock(&rt->mu);
            drain_microtasks(rt);
        }
        break;
    }

    case CMD_POST_VSYNC: {
        run_raf_batch(rt, cmd->vsync_ms);
        break;
    }

    case CMD_RUN_GC: {
        drain_microtasks(rt);
        JS_RunGC(rt->qjs_rt);
        refresh_qjs_mem_stats(rt);
        complete_sync_reply(rt, cmd->reply, BREACT_OK, NULL, 0u);
        break;
    }

    case CMD_DRAIN_IDLE: {
        int early_done = 0;
        int drain_rc = drain_microtasks_ex(rt, cmd->reply);
        if (drain_rc == BREACT_DRAIN_SHUTDOWN) {
            complete_sync_reply(rt, cmd->reply, BREACT_ERR_CLOSED, NULL, 0u);
            break;
        }
        if (drain_rc == BREACT_DRAIN_TIMEOUT) {
            complete_sync_reply(rt, cmd->reply, BREACT_ERR_TIMEOUT, NULL, 0u);
            break;
        }

        /* Drain queued macrotasks and microtasks while honoring shutdown and deadline. */
        while (rt->macro_head != NULL) {
            breact_mutex_lock(&rt->mu);
            int stop = rt->shutdown;
            int abandoned = (cmd->reply && cmd->reply->abandoned);
            int has_dl = (cmd->reply && cmd->reply->has_deadline);
            uint64_t dl = cmd->reply ? cmd->reply->deadline_ns : 0u;
            breact_mutex_unlock(&rt->mu);
            if (stop) {
                complete_sync_reply(rt, cmd->reply, BREACT_ERR_CLOSED, NULL, 0u);
                early_done = 1;
                break;
            }
            if (abandoned || (has_dl && breact_now_ns() >= dl)) {
                complete_sync_reply(rt, cmd->reply, BREACT_ERR_TIMEOUT, NULL, 0u);
                early_done = 1;
                break;
            }

            BreactMacroNode *m = rt->macro_head;
            rt->macro_head = m->next;
            if (!rt->macro_head) {
                rt->macro_tail = NULL;
            }
            JSValue dispatch_fn = JS_GetPropertyStr(ctx, m->port, "_dispatch");
            if (JS_IsFunction(ctx, dispatch_fn)) {
                JSValue res = JS_Call(ctx, dispatch_fn, m->port, 1, &m->data);
                if (JS_IsException(res)) {
                    emit_async_exception(rt, ctx);
                } else {
                    JS_FreeValue(ctx, res);
                }
            }
            JS_FreeValue(ctx, dispatch_fn);
            JS_FreeValue(ctx, m->port);
            JS_FreeValue(ctx, m->data);
            free(m);

            breact_mutex_lock(&rt->mu);
            rt->stats.total_macrotasks_run++;
            breact_mutex_unlock(&rt->mu);

            drain_rc = drain_microtasks_ex(rt, cmd->reply);
            if (drain_rc == BREACT_DRAIN_SHUTDOWN) {
                complete_sync_reply(rt, cmd->reply, BREACT_ERR_CLOSED, NULL, 0u);
                early_done = 1;
                break;
            }
            if (drain_rc == BREACT_DRAIN_TIMEOUT) {
                complete_sync_reply(rt, cmd->reply, BREACT_ERR_TIMEOUT, NULL, 0u);
                early_done = 1;
                break;
            }
        }
        if (!early_done) {
            refresh_qjs_mem_stats(rt);
            complete_sync_reply(rt, cmd->reply, BREACT_OK, NULL, 0u);
        }
        break;
    }
    }
}

static void free_cmd_node(BreactCmdNode *cmd) {
    free(cmd->filename);
    free(cmd->data);
    free(cmd);
}

static int run_one_macrotask(BreactRuntime *rt) {
    JSContext *ctx = rt->qjs_ctx;
    uint64_t now = breact_now_ns();

    /* 1. Due timers (monotonic deadline reached). */
    if (rt->timers && rt->timers->due_ns <= now) {
        BreactTimerNode *t = rt->timers;
        rt->timers = t->next;
        JSValue res = JS_Call(ctx, t->callback, JS_UNDEFINED, t->argc, t->argv);
        if (JS_IsException(res)) {
            emit_async_exception(rt, ctx);
        } else {
            JS_FreeValue(ctx, res);
        }
        JS_FreeValue(ctx, t->callback);
        for (int i = 0; i < t->argc; i++) {
            JS_FreeValue(ctx, t->argv[i]);
        }
        free(t->argv);
        free(t);

        breact_mutex_lock(&rt->mu);
        rt->stats.total_macrotasks_run++;
        breact_mutex_unlock(&rt->mu);
        drain_microtasks(rt);
        return 1;
    }

    /* 2. True host macrotask MessageChannel delivery. */
    if (rt->macro_head) {
        BreactMacroNode *m = rt->macro_head;
        rt->macro_head = m->next;
        if (!rt->macro_head) {
            rt->macro_tail = NULL;
        }
        JSValue dispatch_fn = JS_GetPropertyStr(ctx, m->port, "_dispatch");
        if (JS_IsFunction(ctx, dispatch_fn)) {
            JSValue res = JS_Call(ctx, dispatch_fn, m->port, 1, &m->data);
            if (JS_IsException(res)) {
                emit_async_exception(rt, ctx);
            } else {
                JS_FreeValue(ctx, res);
            }
        }
        JS_FreeValue(ctx, dispatch_fn);
        JS_FreeValue(ctx, m->port);
        JS_FreeValue(ctx, m->data);
        free(m);

        breact_mutex_lock(&rt->mu);
        rt->stats.total_macrotasks_run++;
        breact_mutex_unlock(&rt->mu);
        drain_microtasks(rt);
        return 1;
    }

    /* 3. Auto fallback rAF tick if enabled and deadline elapsed. */
    if (rt->raf_head && rt->raf_interval_ms != BREACT_RAF_MANUAL_ONLY &&
        rt->next_auto_raf_ns > 0u && now >= rt->next_auto_raf_ns) {
        double ts_ms = (now >= rt->start_ns) ? ((double)(now - rt->start_ns) / 1000000.0) : 0.0;
        run_raf_batch(rt, ts_ms);
        return 1;
    }

    return 0;
}

static void js_thread_body(BreactRuntime *rt) {
    uint64_t actual_stack = breact_current_stack_size(rt->requested_os_stack_bytes);
    uint64_t tid = breact_current_thread_id();

    rt->qjs_rt = JS_NewRuntime();
    if (!rt->qjs_rt) {
        breact_mutex_lock(&rt->mu);
        rt->js_init_failed = 1;
        breact_cond_broadcast(&rt->ui_cv);
        breact_mutex_unlock(&rt->mu);
        return;
    }

    JS_UpdateStackTop(rt->qjs_rt);
    JS_SetMaxStackSize(rt->qjs_rt, (size_t)rt->js_max_stack_bytes);
    if (rt->memory_limit_bytes > 0u) {
        JS_SetMemoryLimit(rt->qjs_rt, (size_t)rt->memory_limit_bytes);
    }

    rt->qjs_ctx = JS_NewContext(rt->qjs_rt);
    if (!rt->qjs_ctx) {
        JS_FreeRuntime(rt->qjs_rt);
        rt->qjs_rt = NULL;
        breact_mutex_lock(&rt->mu);
        rt->js_init_failed = 1;
        breact_cond_broadcast(&rt->ui_cv);
        breact_mutex_unlock(&rt->mu);
        return;
    }

    JS_SetContextOpaque(rt->qjs_ctx, rt);
    rt->msg_handler = JS_UNDEFINED;

    if (install_host_globals(rt, rt->qjs_ctx) != 0) {
        JS_FreeContext(rt->qjs_ctx);
        JS_FreeRuntime(rt->qjs_rt);
        rt->qjs_ctx = NULL;
        rt->qjs_rt = NULL;
        breact_mutex_lock(&rt->mu);
        rt->js_init_failed = 1;
        breact_cond_broadcast(&rt->ui_cv);
        breact_mutex_unlock(&rt->mu);
        return;
    }

    refresh_qjs_mem_stats(rt);

    breact_mutex_lock(&rt->mu);
    rt->stats.actual_os_stack_bytes = actual_stack;
    rt->stats.js_max_stack_bytes = rt->js_max_stack_bytes;
    rt->stats.js_thread_id = tid;
    rt->js_ready = 1;
    breact_cond_broadcast(&rt->ui_cv);
    breact_mutex_unlock(&rt->mu);

    /* Main dedicated JS event loop. */
    for (;;) {
        breact_mutex_lock(&rt->mu);
        int shutting_down = rt->shutdown;
        breact_mutex_unlock(&rt->mu);
        if (shutting_down) {
            break;
        }

        JS_UpdateStackTop(rt->qjs_rt);

        /* Always drain pending microtasks unless shutdown interrupts. */
        if (drain_microtasks(rt) == BREACT_DRAIN_SHUTDOWN) {
            break;
        }

        /* Pop one UI->JS command if present. */
        BreactCmdNode *cmd = NULL;
        breact_mutex_lock(&rt->mu);
        shutting_down = rt->shutdown;
        if (!shutting_down && rt->cmd_head) {
            cmd = rt->cmd_head;
            rt->cmd_head = cmd->next;
            if (!rt->cmd_head) {
                rt->cmd_tail = NULL;
            }
        }
        breact_mutex_unlock(&rt->mu);

        if (shutting_down) {
            break;
        }

        if (cmd) {
            exec_cmd(rt, cmd);
            free_cmd_node(cmd);
            continue;
        }

        if (run_one_macrotask(rt)) {
            continue;
        }

        /* Compute earliest wake-up deadline across timers and auto-rAF. */
        uint64_t next_due = 0u;
        if (rt->timers) {
            next_due = rt->timers->due_ns;
        }
        if (rt->raf_head && rt->raf_interval_ms != BREACT_RAF_MANUAL_ONLY && rt->next_auto_raf_ns > 0u) {
            if (next_due == 0u || rt->next_auto_raf_ns < next_due) {
                next_due = rt->next_auto_raf_ns;
            }
        }

        breact_mutex_lock(&rt->mu);
        if (!rt->shutdown && !rt->cmd_head) {
            if (next_due == 0u) {
                breact_cond_wait(&rt->js_cv, &rt->mu);
            } else {
                uint64_t now = breact_now_ns();
                if (next_due > now) {
                    uint64_t diff_ns = next_due - now;
#ifdef _WIN32
                    uint32_t ms = (uint32_t)((diff_ns + 999999ULL) / 1000000ULL);
                    if (ms == 0u) ms = 1u;
                    breact_cond_timedwait_ms(&rt->js_cv, &rt->mu, ms);
#else
                    breact_cond_timedwait_ns(&rt->js_cv, &rt->mu, diff_ns);
#endif
                }
            }
        }
        breact_mutex_unlock(&rt->mu);
    }

    /* Fail any commands enqueued concurrently with shutdown. */
    breact_mutex_lock(&rt->mu);
    BreactCmdNode *rem_cmds = rt->cmd_head;
    rt->cmd_head = NULL;
    rt->cmd_tail = NULL;
    breact_mutex_unlock(&rt->mu);
    while (rem_cmds) {
        BreactCmdNode *next = rem_cmds->next;
        if (rem_cmds->reply) {
            complete_sync_reply(rt, rem_cmds->reply, BREACT_ERR_CLOSED, NULL, 0u);
        }
        free_cmd_node(rem_cmds);
        rem_cmds = next;
    }

    /* Release all JSValues owned by host queues before tearing down context/runtime. */
    JS_FreeValue(rt->qjs_ctx, rt->msg_handler);
    rt->msg_handler = JS_UNDEFINED;

    while (rt->macro_head) {
        BreactMacroNode *m = rt->macro_head;
        rt->macro_head = m->next;
        JS_FreeValue(rt->qjs_ctx, m->port);
        JS_FreeValue(rt->qjs_ctx, m->data);
        free(m);
    }
    rt->macro_tail = NULL;

    while (rt->timers) {
        BreactTimerNode *t = rt->timers;
        rt->timers = t->next;
        JS_FreeValue(rt->qjs_ctx, t->callback);
        for (int i = 0; i < t->argc; i++) {
            JS_FreeValue(rt->qjs_ctx, t->argv[i]);
        }
        free(t->argv);
        free(t);
    }

    while (rt->raf_head) {
        BreactRafNode *r = rt->raf_head;
        rt->raf_head = r->next;
        JS_FreeValue(rt->qjs_ctx, r->callback);
        free(r);
    }
    rt->raf_tail = NULL;

    while (rt->raf_active_head) {
        BreactRafNode *r = rt->raf_active_head;
        rt->raf_active_head = r->next;
        JS_FreeValue(rt->qjs_ctx, r->callback);
        free(r);
    }

    /* Freeing context/runtime triggers finalizers for any remaining JsOwned pool ArrayBuffers. */
    JS_FreeContext(rt->qjs_ctx);
    rt->qjs_ctx = NULL;
    JS_FreeRuntime(rt->qjs_rt);
    rt->qjs_rt = NULL;
}

#ifdef _WIN32
static unsigned __stdcall js_thread_entry(void *arg) {
    js_thread_body((BreactRuntime *)arg);
    return 0u;
}
#else
static void *js_thread_entry(void *arg) {
    js_thread_body((BreactRuntime *)arg);
    return NULL;
}
#endif

/* ---------- Helper to submit sync commands from UI thread ---------- */

static int32_t copy_or_stash_output(
    BreactRuntime *rt,
    uint8_t *src,
    size_t src_len,
    uint8_t *out_buf,
    size_t out_cap,
    uint64_t *out_len
) {
    if (out_len) {
        *out_len = (uint64_t)src_len;
    }
    if (src_len == 0u) {
        free(src);
        return BREACT_OK;
    }
    if (out_buf && out_cap >= src_len) {
        memcpy(out_buf, src, src_len);
        free(src);
        return BREACT_OK;
    }
    /* Stash full output in rt->overflow_buf so caller can retrieve without re-running JS. */
    breact_mutex_lock(&rt->mu);
    free(rt->overflow_buf);
    rt->overflow_buf = src;
    rt->overflow_len = src_len;
    breact_mutex_unlock(&rt->mu);
    return BREACT_ERR_BUFFER_TOO_SMALL;
}

static int32_t submit_sync_cmd_timed(
    BreactRuntime *rt,
    BreactCmdKind kind,
    const uint8_t *filename,
    size_t filename_len,
    const uint8_t *data,
    size_t data_len,
    uint8_t *out_buf,
    size_t out_cap,
    uint64_t *out_len,
    int has_timeout,
    uint32_t timeout_ms
) {
    if (out_len) {
        *out_len = 0u;
    }
    BreactCmdNode *cmd = (BreactCmdNode *)calloc(1, sizeof(BreactCmdNode));
    if (!cmd) {
        return BREACT_ERR_OOM;
    }
    cmd->kind = kind;
    if (filename && filename_len > 0) {
        cmd->filename = (char *)malloc(filename_len + 1u);
        if (!cmd->filename) {
            free(cmd);
            return BREACT_ERR_OOM;
        }
        memcpy(cmd->filename, filename, filename_len);
        cmd->filename[filename_len] = '\0';
    }
    if (data && data_len > 0) {
        cmd->data = (uint8_t *)malloc(data_len + 1u);
        if (!cmd->data) {
            free_cmd_node(cmd);
            return BREACT_ERR_OOM;
        }
        memcpy(cmd->data, data, data_len);
        cmd->data[data_len] = '\0';
        cmd->data_len = data_len;
    }

    BreactSyncReply *reply = (BreactSyncReply *)calloc(1, sizeof(BreactSyncReply));
    if (!reply) {
        free_cmd_node(cmd);
        return BREACT_ERR_OOM;
    }
    breact_cond_init(&reply->done_cv);
    reply->refcount = 2; /* 1 for caller, 1 for JS thread cmd->reply */
    cmd->reply = reply;

    uint64_t deadline_ns = has_timeout
        ? (breact_now_ns() + (uint64_t)timeout_ms * 1000000ULL)
        : 0u;
    reply->has_deadline = has_timeout ? 1 : 0;
    reply->deadline_ns = deadline_ns;

    breact_mutex_lock(&rt->mu);
    if (rt->shutdown) {
        breact_mutex_unlock(&rt->mu);
        sync_reply_free(reply);
        free_cmd_node(cmd);
        return BREACT_ERR_CLOSED;
    }
    if (rt->cmd_tail) {
        rt->cmd_tail->next = cmd;
    } else {
        rt->cmd_head = cmd;
    }
    rt->cmd_tail = cmd;
    breact_cond_signal(&rt->js_cv);

    if (!has_timeout) {
        while (!reply->done) {
            breact_cond_wait(&reply->done_cv, &rt->mu);
        }
    } else {
        while (!reply->done) {
            if (timeout_ms == 0u) {
                break;
            }
            uint64_t now = breact_now_ns();
            if (now >= deadline_ns) {
                break;
            }
            uint64_t rem_ms = (deadline_ns - now + 999999ULL) / 1000000ULL;
            if (rem_ms > 0xFFFFFFFFULL) {
                rem_ms = 0xFFFFFFFFULL;
            }
            breact_cond_timedwait_ms(&reply->done_cv, &rt->mu, (uint32_t)rem_ms);
        }
    }

    int completed = reply->done;
    int32_t status = BREACT_ERR_TIMEOUT;
    uint8_t *bytes = NULL;
    size_t blen = 0u;
    if (completed) {
        status = reply->status;
        bytes = reply->out_bytes;
        blen = reply->out_len;
        reply->out_bytes = NULL;
        reply->out_len = 0u;
    } else {
        reply->abandoned = 1;
    }
    reply->refcount--;
    int should_free = (reply->refcount == 0);
    breact_mutex_unlock(&rt->mu);

    if (should_free) {
        sync_reply_free(reply);
    }

    if (!completed) {
        return BREACT_ERR_TIMEOUT;
    }

    int32_t copy_rc = copy_or_stash_output(rt, bytes, blen, out_buf, out_cap, out_len);
    if (status != BREACT_OK) {
        return (copy_rc == BREACT_ERR_BUFFER_TOO_SMALL && status == BREACT_OK)
            ? BREACT_ERR_BUFFER_TOO_SMALL
            : status;
    }
    return copy_rc;
}

static int32_t submit_sync_cmd(
    BreactRuntime *rt,
    BreactCmdKind kind,
    const uint8_t *filename,
    size_t filename_len,
    const uint8_t *data,
    size_t data_len,
    uint8_t *out_buf,
    size_t out_cap,
    uint64_t *out_len
) {
    return submit_sync_cmd_timed(
        rt, kind, filename, filename_len, data, data_len, out_buf, out_cap, out_len, 0, 0u
    );
}

/* ---------- Public C ABI ---------- */

uint64_t breact_qjs_open(const BreactConfig *cfg, int32_t *out_err) {
    if (out_err) {
        *out_err = BREACT_OK;
    }
    ensure_table_init();

    BreactRuntime *rt = (BreactRuntime *)calloc(1, sizeof(BreactRuntime));
    if (!rt) {
        if (out_err) *out_err = BREACT_ERR_OOM;
        return 0u;
    }

    breact_mutex_init(&rt->mu);
    breact_cond_init(&rt->js_cv);
    breact_cond_init(&rt->ui_cv);
    breact_cond_init(&rt->measure_cv);
    breact_cond_init(&rt->pool_cv);

    rt->start_ns = breact_now_ns();
    uint64_t js_stack = (cfg && cfg->js_max_stack_bytes > 0u)
        ? cfg->js_max_stack_bytes
        : BREACT_DEFAULT_JS_STACK_BYTES;
    uint64_t os_stack = (cfg && cfg->os_stack_bytes > 0u)
        ? cfg->os_stack_bytes
        : BREACT_DEFAULT_OS_STACK_BYTES;

    /* Ensure OS thread stack gives headroom above JS_SetMaxStackSize so stack overflow
     * throws a catchable JS RangeError rather than hitting the OS guard page. */
#ifdef BREACT_HAS_SANITIZER
    const uint64_t headroom = 2u * 1024u * 1024u;
#else
    const uint64_t headroom = 512u * 1024u;
#endif
    if (os_stack < js_stack + headroom) {
        os_stack = js_stack + headroom;
    }
    /* Round up to 64 KiB boundary. */
    os_stack = (os_stack + 65535ULL) & ~65535ULL;

    rt->requested_os_stack_bytes = os_stack;
    rt->js_max_stack_bytes = js_stack;
    rt->memory_limit_bytes = cfg ? cfg->memory_limit_bytes : 0u;
    rt->buffer_capacity = (cfg && cfg->buffer_capacity > 0u)
        ? cfg->buffer_capacity
        : BREACT_DEFAULT_BUFFER_CAPACITY;
    rt->raf_interval_ms = (cfg && cfg->raf_interval_ms > 0u)
        ? cfg->raf_interval_ms
        : BREACT_DEFAULT_RAF_INTERVAL_MS;

    for (uint32_t i = 0; i < BREACT_BUFFER_POOL_SIZE; i++) {
        rt->slots[i].rt = rt;
        rt->slots[i].slot_id = i;
        rt->slots[i].capacity = rt->buffer_capacity;
        rt->slots[i].state = BREACT_BUF_RECYCLED;
        rt->slots[i].data = (uint8_t *)calloc(1, rt->buffer_capacity);
        if (!rt->slots[i].data) {
            for (uint32_t j = 0; j < i; j++) {
                free(rt->slots[j].data);
            }
            breact_cond_destroy(&rt->pool_cv);
            breact_cond_destroy(&rt->measure_cv);
            breact_cond_destroy(&rt->ui_cv);
            breact_cond_destroy(&rt->js_cv);
            breact_mutex_destroy(&rt->mu);
            free(rt);
            if (out_err) *out_err = BREACT_ERR_OOM;
            return 0u;
        }
    }

    /* Spawn dedicated OS JS thread with explicit >= 2 MB C stack. */
#ifdef _WIN32
    unsigned win_stack = (os_stack > (uint64_t)(UINT_MAX & ~65535u))
        ? (unsigned)(UINT_MAX & ~65535u)
        : (unsigned)os_stack;
    uintptr_t h = _beginthreadex(
        NULL,
        win_stack,
        js_thread_entry,
        rt,
        STACK_SIZE_PARAM_IS_A_RESERVATION,
        NULL
    );
    if (h == 0) {
        goto fail_thread;
    }
    rt->js_thread = (HANDLE)h;
    rt->thread_started = 1;
#else
    pthread_attr_t attr;
    if (pthread_attr_init(&attr) != 0) {
        goto fail_thread;
    }
    if (pthread_attr_setstacksize(&attr, (size_t)os_stack) != 0) {
        pthread_attr_destroy(&attr);
        goto fail_thread;
    }
    int prc = pthread_create(&rt->js_thread, &attr, js_thread_entry, rt);
    pthread_attr_destroy(&attr);
    if (prc != 0) {
        goto fail_thread;
    }
    rt->thread_started = 1;
#endif

    breact_mutex_lock(&rt->mu);
    while (!rt->js_ready && !rt->js_init_failed) {
        breact_cond_wait(&rt->ui_cv, &rt->mu);
    }
    int failed = rt->js_init_failed;
    breact_mutex_unlock(&rt->mu);

    if (failed) {
#ifdef _WIN32
        WaitForSingleObject(rt->js_thread, INFINITE);
        CloseHandle(rt->js_thread);
#else
        pthread_join(rt->js_thread, NULL);
#endif
        goto fail_thread;
    }

    uint64_t handle = 0u;
    breact_mutex_lock(&g_table_mu);
    for (uint32_t i = 0; i < BREACT_MAX_RUNTIMES; i++) {
        if (g_handles[i].rt == NULL && !g_handles[i].closing) {
            uint64_t gen = g_next_handle_gen++;
            if (gen == 0u) gen = g_next_handle_gen++;
            g_handles[i].rt = rt;
            g_handles[i].gen = gen;
            g_handles[i].in_flight = 0u;
            g_handles[i].closing = 0;
            handle = encode_handle(i, gen);
            break;
        }
    }
    breact_mutex_unlock(&g_table_mu);

    if (handle == 0u) {
        breact_mutex_lock(&rt->mu);
        rt->shutdown = 1;
        breact_cond_broadcast(&rt->js_cv);
        breact_mutex_unlock(&rt->mu);
#ifdef _WIN32
        WaitForSingleObject(rt->js_thread, INFINITE);
        CloseHandle(rt->js_thread);
#else
        pthread_join(rt->js_thread, NULL);
#endif
        goto fail_thread;
    }

    return handle;

fail_thread:
    for (uint32_t i = 0; i < BREACT_BUFFER_POOL_SIZE; i++) {
        free(rt->slots[i].data);
    }
    breact_cond_destroy(&rt->pool_cv);
    breact_cond_destroy(&rt->measure_cv);
    breact_cond_destroy(&rt->ui_cv);
    breact_cond_destroy(&rt->js_cv);
    breact_mutex_destroy(&rt->mu);
    free(rt);
    if (out_err) *out_err = BREACT_ERR_THREAD_START;
    return 0u;
}

void breact_qjs_close(uint64_t handle) {
    uint32_t idx = 0;
    uint64_t gen = 0;
    if (!decode_handle(handle, &idx, &gen)) {
        return;
    }
    ensure_table_init();

    breact_mutex_lock(&g_table_mu);
    BreactHandleEntry *e = &g_handles[idx];
    if (e->rt == NULL || e->gen != gen || e->closing) {
        breact_mutex_unlock(&g_table_mu);
        return;
    }
    BreactRuntime *rt = e->rt;
    e->closing = 1;

    /* Signal shutdown early so any blocked in-flight callers wake immediately. */
    breact_mutex_lock(&rt->mu);
    rt->shutdown = 1;
    if (rt->pending_measure.active && !rt->pending_measure.done) {
        rt->pending_measure.reply_status = BREACT_MEASURE_CLOSED;
        rt->pending_measure.done = 1;
        rt->stats.total_measures_cancelled++;
    }
    breact_cond_broadcast(&rt->measure_cv);
    breact_cond_broadcast(&rt->pool_cv);
    breact_cond_broadcast(&rt->ui_cv);
    breact_cond_broadcast(&rt->js_cv);
    breact_mutex_unlock(&rt->mu);

    while (e->in_flight > 0u) {
        breact_cond_wait(&g_table_cv, &g_table_mu);
    }
    e->rt = NULL;
    e->closing = 0;
    breact_mutex_unlock(&g_table_mu);

    if (rt->thread_started) {
#ifdef _WIN32
        WaitForSingleObject(rt->js_thread, INFINITE);
        CloseHandle(rt->js_thread);
#else
        pthread_join(rt->js_thread, NULL);
#endif
        rt->thread_started = 0;
    }

    /* Single-threaded cleanup after JS thread join: drain events and free pool once. */
    while (rt->ev_head) {
        BreactUiEventNode *n = rt->ev_head;
        rt->ev_head = n->next;
        if (n->ev.kind == BREACT_EV_APPLY_COMMIT && n->ev.slot_id < BREACT_BUFFER_POOL_SIZE) {
            if (rt->slots[n->ev.slot_id].state == BREACT_BUF_IN_FLIGHT_TO_UI) {
                rt->slots[n->ev.slot_id].state = BREACT_BUF_RECYCLED;
            }
        }
        free(n->text);
        free(n);
    }
    rt->ev_tail = NULL;

    for (uint32_t i = 0; i < BREACT_BUFFER_POOL_SIZE; i++) {
        rt->slots[i].state = BREACT_BUF_RECYCLED;
        free(rt->slots[i].data);
        rt->slots[i].data = NULL;
    }

    free(rt->overflow_buf);
    rt->overflow_buf = NULL;
    rt->overflow_len = 0u;

    breact_cond_destroy(&rt->pool_cv);
    breact_cond_destroy(&rt->measure_cv);
    breact_cond_destroy(&rt->ui_cv);
    breact_cond_destroy(&rt->js_cv);
    breact_mutex_destroy(&rt->mu);
    free(rt);
}

int32_t breact_qjs_eval_script(
    uint64_t handle,
    const uint8_t *filename,
    size_t filename_len,
    const uint8_t *source,
    size_t source_len,
    uint8_t *out_buf,
    size_t out_cap,
    uint64_t *out_len
) {
    BreactRuntime *rt = acquire_handle(handle);
    if (!rt) {
        return BREACT_ERR_CLOSED;
    }
    int32_t rc = submit_sync_cmd(
        rt, CMD_EVAL_SCRIPT, filename, filename_len, source, source_len, out_buf, out_cap, out_len
    );
    release_handle(handle);
    return rc;
}

int32_t breact_qjs_compile_bytecode(
    uint64_t handle,
    const uint8_t *filename,
    size_t filename_len,
    const uint8_t *source,
    size_t source_len,
    uint8_t *out_buf,
    size_t out_cap,
    uint64_t *out_len
) {
    BreactRuntime *rt = acquire_handle(handle);
    if (!rt) {
        return BREACT_ERR_CLOSED;
    }
    int32_t rc = submit_sync_cmd(
        rt, CMD_COMPILE_BYTECODE, filename, filename_len, source, source_len, out_buf, out_cap, out_len
    );
    release_handle(handle);
    return rc;
}

int32_t breact_qjs_eval_bytecode(
    uint64_t handle,
    const uint8_t *bytecode,
    size_t bytecode_len,
    uint8_t *out_buf,
    size_t out_cap,
    uint64_t *out_len
) {
    BreactRuntime *rt = acquire_handle(handle);
    if (!rt) {
        return BREACT_ERR_CLOSED;
    }
    int32_t rc = submit_sync_cmd(
        rt, CMD_EVAL_BYTECODE, NULL, 0u, bytecode, bytecode_len, out_buf, out_cap, out_len
    );
    release_handle(handle);
    return rc;
}

int32_t breact_qjs_take_overflow(
    uint64_t handle,
    uint8_t *out_buf,
    size_t out_cap,
    uint64_t *out_len
) {
    BreactRuntime *rt = acquire_handle(handle);
    if (!rt) {
        return BREACT_ERR_CLOSED;
    }
    int32_t rc = BREACT_OK;
    breact_mutex_lock(&rt->mu);
    if (out_len) {
        *out_len = (uint64_t)rt->overflow_len;
    }
    if (rt->overflow_len == 0u) {
        rc = BREACT_OK;
    } else if (!out_buf || out_cap < rt->overflow_len) {
        rc = BREACT_ERR_BUFFER_TOO_SMALL;
    } else {
        memcpy(out_buf, rt->overflow_buf, rt->overflow_len);
        free(rt->overflow_buf);
        rt->overflow_buf = NULL;
        rt->overflow_len = 0u;
        rc = BREACT_OK;
    }
    breact_mutex_unlock(&rt->mu);
    release_handle(handle);
    return rc;
}

int32_t breact_qjs_post_message(
    uint64_t handle,
    uint32_t kind,
    uint32_t root_id,
    uint64_t epoch,
    uint64_t seq,
    const uint8_t *payload,
    size_t payload_len
) {
    BreactRuntime *rt = acquire_handle(handle);
    if (!rt) {
        return BREACT_ERR_CLOSED;
    }
    BreactCmdNode *cmd = (BreactCmdNode *)calloc(1, sizeof(BreactCmdNode));
    if (!cmd) {
        release_handle(handle);
        return BREACT_ERR_OOM;
    }
    cmd->kind = CMD_POST_MESSAGE;
    cmd->msg_kind = kind;
    cmd->root_id = root_id;
    cmd->epoch = epoch;
    cmd->seq = seq;
    if (payload && payload_len > 0) {
        cmd->data = (uint8_t *)malloc(payload_len);
        if (!cmd->data) {
            free(cmd);
            release_handle(handle);
            return BREACT_ERR_OOM;
        }
        memcpy(cmd->data, payload, payload_len);
        cmd->data_len = payload_len;
    }

    breact_mutex_lock(&rt->mu);
    if (rt->shutdown) {
        breact_mutex_unlock(&rt->mu);
        free_cmd_node(cmd);
        release_handle(handle);
        return BREACT_ERR_CLOSED;
    }
    if (rt->cmd_tail) {
        rt->cmd_tail->next = cmd;
    } else {
        rt->cmd_head = cmd;
    }
    rt->cmd_tail = cmd;
    breact_cond_signal(&rt->js_cv);
    breact_mutex_unlock(&rt->mu);

    release_handle(handle);
    return BREACT_OK;
}

int32_t breact_qjs_post_vsync(uint64_t handle, double timestamp_ms) {
    BreactRuntime *rt = acquire_handle(handle);
    if (!rt) {
        return BREACT_ERR_CLOSED;
    }
    BreactCmdNode *cmd = (BreactCmdNode *)calloc(1, sizeof(BreactCmdNode));
    if (!cmd) {
        release_handle(handle);
        return BREACT_ERR_OOM;
    }
    cmd->kind = CMD_POST_VSYNC;
    cmd->vsync_ms = timestamp_ms;

    breact_mutex_lock(&rt->mu);
    if (rt->shutdown) {
        breact_mutex_unlock(&rt->mu);
        free_cmd_node(cmd);
        release_handle(handle);
        return BREACT_ERR_CLOSED;
    }
    if (rt->cmd_tail) {
        rt->cmd_tail->next = cmd;
    } else {
        rt->cmd_head = cmd;
    }
    rt->cmd_tail = cmd;
    breact_cond_signal(&rt->js_cv);
    breact_mutex_unlock(&rt->mu);

    release_handle(handle);
    return BREACT_OK;
}

int32_t breact_qjs_poll_event(
    uint64_t handle,
    uint32_t timeout_ms,
    BreactEvent *out_ev,
    uint8_t *out_text,
    size_t out_text_cap,
    uint64_t *out_text_len
) {
    if (!out_ev) {
        return BREACT_ERR_INVALID_ARG;
    }
    memset(out_ev, 0, sizeof(*out_ev));
    if (out_text_len) {
        *out_text_len = 0u;
    }

    BreactRuntime *rt = acquire_handle(handle);
    if (!rt) {
        return BREACT_ERR_CLOSED;
    }

    uint64_t deadline_ns = timeout_ms > 0u
        ? (breact_now_ns() + (uint64_t)timeout_ms * 1000000ULL)
        : 0u;

    BreactUiEventNode *node = NULL;
    breact_mutex_lock(&rt->mu);
    for (;;) {
        if (rt->ev_head) {
            node = rt->ev_head;
            rt->ev_head = node->next;
            if (!rt->ev_head) {
                rt->ev_tail = NULL;
            }
            if (rt->pending_ui_events > 0u) {
                rt->pending_ui_events--;
            }
            rt->stats.pending_ui_events = rt->pending_ui_events;

            /* Transition commit slot ownership: InFlightToUi -> UiOwned. */
            if (node->ev.kind == BREACT_EV_APPLY_COMMIT) {
                if (node->ev.slot_id < BREACT_BUFFER_POOL_SIZE) {
                    BreactBufSlot *s = &rt->slots[node->ev.slot_id];
                    if (s->state == BREACT_BUF_IN_FLIGHT_TO_UI &&
                        s->generation == node->ev.generation) {
                        s->state = BREACT_BUF_UI_OWNED;
                    } else {
                        rt->stats.total_invalid_state_events++;
                    }
                } else {
                    rt->stats.total_invalid_state_events++;
                }
            }
            break;
        }
        if (rt->shutdown || timeout_ms == 0u) {
            break;
        }
        uint64_t now = breact_now_ns();
        if (now >= deadline_ns) {
            break;
        }
        uint64_t rem_ms = (deadline_ns - now + 999999ULL) / 1000000ULL;
        if (rem_ms > 0xFFFFFFFFULL) {
            rem_ms = 0xFFFFFFFFULL;
        }
        breact_cond_timedwait_ms(&rt->ui_cv, &rt->mu, (uint32_t)rem_ms);
    }
    int closed = rt->shutdown;
    breact_mutex_unlock(&rt->mu);

    if (!node) {
        release_handle(handle);
        return closed ? BREACT_ERR_CLOSED : BREACT_ERR_TIMEOUT;
    }

    *out_ev = node->ev;
    int32_t rc = BREACT_OK;
    if (node->text && node->text_len > 0u) {
        rc = copy_or_stash_output(rt, node->text, node->text_len, out_text, out_text_cap, out_text_len);
        node->text = NULL;
    }
    free(node->text);
    free(node);
    release_handle(handle);
    return rc;
}

int32_t breact_qjs_read_ui_buffer(
    uint64_t handle,
    uint32_t slot_id,
    uint64_t generation,
    uint8_t *out_buf,
    size_t out_cap,
    uint64_t *out_len
) {
    if (out_len) {
        *out_len = 0u;
    }
    BreactRuntime *rt = acquire_handle(handle);
    if (!rt) {
        return BREACT_ERR_CLOSED;
    }
    int32_t rc = BREACT_OK;
    breact_mutex_lock(&rt->mu);
    if (slot_id >= BREACT_BUFFER_POOL_SIZE) {
        rc = BREACT_ERR_INVALID_ARG;
    } else {
        BreactBufSlot *s = &rt->slots[slot_id];
        if (s->state != BREACT_BUF_UI_OWNED || s->generation != generation) {
            rc = BREACT_ERR_INVALID_STATE;
        } else {
            uint32_t n = s->pending_commit_bytes;
            if (out_len) {
                *out_len = (uint64_t)n;
            }
            if (n > 0u) {
                if (!out_buf || out_cap < n) {
                    rc = BREACT_ERR_BUFFER_TOO_SMALL;
                } else {
                    memcpy(out_buf, s->data, n);
                }
            }
        }
    }
    breact_mutex_unlock(&rt->mu);
    release_handle(handle);
    return rc;
}

int32_t breact_qjs_recycle_buffer(
    uint64_t handle,
    uint32_t slot_id,
    uint64_t generation
) {
    BreactRuntime *rt = acquire_handle(handle);
    if (!rt) {
        return BREACT_ERR_CLOSED;
    }
    int32_t rc = BREACT_OK;
    breact_mutex_lock(&rt->mu);
    if (slot_id >= BREACT_BUFFER_POOL_SIZE) {
        rc = BREACT_ERR_INVALID_ARG;
    } else {
        BreactBufSlot *s = &rt->slots[slot_id];
        if (s->state != BREACT_BUF_UI_OWNED || s->generation != generation) {
            rc = BREACT_ERR_INVALID_STATE;
        } else {
            s->state = BREACT_BUF_RECYCLED;
            s->pending_commit_bytes = 0u;
            rt->stats.total_recycles++;
            breact_cond_broadcast(&rt->pool_cv);
        }
    }
    breact_mutex_unlock(&rt->mu);
    release_handle(handle);
    return rc;
}

int32_t breact_qjs_reply_measure(
    uint64_t handle,
    uint64_t request_id,
    uint32_t status,
    const BreactMetrics *metrics
) {
    BreactRuntime *rt = acquire_handle(handle);
    if (!rt) {
        return BREACT_ERR_CLOSED;
    }
    int32_t rc = BREACT_ERR_NOT_FOUND;
    breact_mutex_lock(&rt->mu);
    if (rt->pending_measure.active && !rt->pending_measure.done &&
        rt->pending_measure.request_id == request_id) {
        rt->pending_measure.reply_status = status;
        if (metrics) {
            rt->pending_measure.metrics = *metrics;
        } else {
            memset(&rt->pending_measure.metrics, 0, sizeof(rt->pending_measure.metrics));
        }
        rt->pending_measure.done = 1;
        if (status == BREACT_MEASURE_OK) {
            rt->stats.total_measures_completed++;
        } else {
            rt->stats.total_measures_cancelled++;
        }
        breact_cond_broadcast(&rt->measure_cv);
        rc = BREACT_OK;
    }
    breact_mutex_unlock(&rt->mu);
    release_handle(handle);
    return rc;
}

int32_t breact_qjs_cancel_root(
    uint64_t handle,
    uint32_t root_id,
    uint64_t epoch
) {
    BreactRuntime *rt = acquire_handle(handle);
    if (!rt) {
        return BREACT_ERR_CLOSED;
    }

    breact_mutex_lock(&rt->mu);
    record_root_cancelled_locked(rt, root_id, epoch);
    if (rt->pending_measure.active && !rt->pending_measure.done &&
        rt->pending_measure.root_id == root_id &&
        rt->pending_measure.epoch <= epoch) {
        rt->pending_measure.reply_status = BREACT_MEASURE_CLOSED;
        memset(&rt->pending_measure.metrics, 0, sizeof(rt->pending_measure.metrics));
        rt->pending_measure.done = 1;
        rt->stats.total_measures_cancelled++;
        breact_cond_broadcast(&rt->measure_cv);
    }

    /* Also enqueue async close notification so JS marks root.alive = false. */
    if (!rt->shutdown) {
        BreactCmdNode *cmd = (BreactCmdNode *)calloc(1, sizeof(BreactCmdNode));
        if (cmd) {
            cmd->kind = CMD_POST_MESSAGE;
            cmd->msg_kind = BREACT_MSG_ROOT_CLOSED;
            cmd->root_id = root_id;
            cmd->epoch = epoch;
            if (rt->cmd_tail) {
                rt->cmd_tail->next = cmd;
            } else {
                rt->cmd_head = cmd;
            }
            rt->cmd_tail = cmd;
            breact_cond_signal(&rt->js_cv);
        }
    }
    breact_mutex_unlock(&rt->mu);

    release_handle(handle);
    return BREACT_OK;
}

int32_t breact_qjs_resize_root(
    uint64_t handle,
    uint32_t root_id,
    uint64_t old_epoch,
    uint64_t new_epoch
) {
    BreactRuntime *rt = acquire_handle(handle);
    if (!rt) {
        return BREACT_ERR_CLOSED;
    }

    breact_mutex_lock(&rt->mu);
    /* Cancel any pending measurement for <= old_epoch while keeping new_epoch live. */
    record_root_cancelled_locked(rt, root_id, old_epoch);
    if (rt->pending_measure.active && !rt->pending_measure.done &&
        rt->pending_measure.root_id == root_id &&
        rt->pending_measure.epoch <= old_epoch) {
        rt->pending_measure.reply_status = BREACT_MEASURE_CLOSED;
        memset(&rt->pending_measure.metrics, 0, sizeof(rt->pending_measure.metrics));
        rt->pending_measure.done = 1;
        rt->stats.total_measures_cancelled++;
        breact_cond_broadcast(&rt->measure_cv);
    }

    /* Enqueue async resize notification so JS bumps root.epoch while keeping root.alive = true. */
    if (!rt->shutdown) {
        BreactCmdNode *cmd = (BreactCmdNode *)calloc(1, sizeof(BreactCmdNode));
        if (cmd) {
            cmd->kind = CMD_POST_MESSAGE;
            cmd->msg_kind = BREACT_MSG_ROOT_RESIZED;
            cmd->root_id = root_id;
            cmd->epoch = old_epoch;
            cmd->seq = new_epoch;
            if (rt->cmd_tail) {
                rt->cmd_tail->next = cmd;
            } else {
                rt->cmd_head = cmd;
            }
            rt->cmd_tail = cmd;
            breact_cond_signal(&rt->js_cv);
        }
    }
    breact_mutex_unlock(&rt->mu);

    release_handle(handle);
    return BREACT_OK;
}

int32_t breact_qjs_run_gc(uint64_t handle) {
    BreactRuntime *rt = acquire_handle(handle);
    if (!rt) {
        return BREACT_ERR_CLOSED;
    }
    int32_t rc = submit_sync_cmd(rt, CMD_RUN_GC, NULL, 0u, NULL, 0u, NULL, 0u, NULL);
    release_handle(handle);
    return rc;
}

int32_t breact_qjs_drain_idle(uint64_t handle, uint32_t timeout_ms) {
    BreactRuntime *rt = acquire_handle(handle);
    if (!rt) {
        return BREACT_ERR_CLOSED;
    }
    int32_t rc = submit_sync_cmd_timed(
        rt, CMD_DRAIN_IDLE, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 1, timeout_ms
    );
    release_handle(handle);
    return rc;
}

int32_t breact_qjs_stats(uint64_t handle, BreactStats *out_stats) {
    if (!out_stats) {
        return BREACT_ERR_INVALID_ARG;
    }
    BreactRuntime *rt = acquire_handle(handle);
    if (!rt) {
        return BREACT_ERR_CLOSED;
    }
    breact_mutex_lock(&rt->mu);
    *out_stats = rt->stats;
    for (uint32_t i = 0; i < BREACT_BUFFER_POOL_SIZE; i++) {
        out_stats->slot_states[i] = rt->slots[i].state;
    }
    out_stats->pending_ui_events = rt->pending_ui_events;
    breact_mutex_unlock(&rt->mu);
    release_handle(handle);
    return BREACT_OK;
}

uint32_t breact_qjs_engine_version(
    uint32_t *out_major,
    uint32_t *out_minor,
    uint32_t *out_patch
) {
    if (out_major) *out_major = (uint32_t)QJS_VERSION_MAJOR;
    if (out_minor) *out_minor = (uint32_t)QJS_VERSION_MINOR;
    if (out_patch) *out_patch = (uint32_t)QJS_VERSION_PATCH;
    return (((uint32_t)QJS_VERSION_MAJOR) << 16u) |
           (((uint32_t)QJS_VERSION_MINOR) << 8u) |
           ((uint32_t)QJS_VERSION_PATCH);
}
