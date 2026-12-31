#include "breact_js.h"
#include "../../../third_party/quickjs-ng/quickjs.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

enum { LOG_INFO, LOG_WARNING, LOG_ERROR, LOG_EXCEPTION };

typedef struct Task {
    struct Task *next;
    int64_t id;
    uint64_t due_ns; /* Timers only. */
    JSValue callback; /* Or the port that a message is for. */
    int argc;
    JSValue argv[];
} Task;

typedef struct TaskList {
    Task *first;
    Task *last;
} TaskList;

typedef struct Engine {
    uint64_t port;
    JSRuntime *rt;
    JSContext *ctx;
    JSValue receiver; /* Called when the host has messages. */
    int64_t last_id;
    TaskList timers; /* The next one due comes first. */
    TaskList messages;
    TaskList frames;
    TaskList frame; /* The callbacks of the frame that runs now. */
    TaskList rejections; /* Promises that nothing has handled so far, with their errors. */
    uint8_t *output;
    size_t output_len;
} Engine;

static Engine *engine_of(JSContext *ctx) { return JS_GetContextOpaque(ctx); }
static Engine *engine_at(uint64_t js) { return (Engine *)(uintptr_t)js; }

/* ---------- Tasks ---------- */

/* Copies `argv`. Returns NULL and throws if there is no memory. */
static Task *new_task(JSContext *ctx, JSValueConst callback, int argc, JSValueConst *argv) {
    Task *task = js_mallocz(ctx, sizeof(Task) + (size_t)argc * sizeof(JSValue));
    if (!task) return NULL;
    task->id = ++engine_of(ctx)->last_id;
    task->callback = JS_DupValue(ctx, callback);
    task->argc = argc;
    for (int i = 0; i < argc; i++) task->argv[i] = JS_DupValue(ctx, argv[i]);
    return task;
}

static void free_task(JSContext *ctx, Task *task) {
    JS_FreeValue(ctx, task->callback);
    for (int i = 0; i < task->argc; i++) JS_FreeValue(ctx, task->argv[i]);
    js_free(ctx, task);
}

static void append(TaskList *list, Task *task) {
    if (list->last) list->last->next = task;
    else list->first = task;
    list->last = task;
}

static Task *take_first(TaskList *list) {
    Task *task = list->first;
    if (!task) return NULL;
    list->first = task->next;
    if (!list->first) list->last = NULL;
    return task;
}

static int cancel(JSContext *ctx, TaskList *list, int64_t id) {
    Task *before = NULL;
    for (Task *task = list->first; task; before = task, task = task->next) {
        if (task->id != id) continue;
        if (before) before->next = task->next;
        else list->first = task->next;
        if (list->last == task) list->last = before;
        free_task(ctx, task);
        return 1;
    }
    return 0;
}

static void clear(JSContext *ctx, TaskList *list) {
    Task *task;
    while ((task = take_first(list))) free_task(ctx, task);
}

/* ---------- Errors and microtasks ---------- */

static void log_text(Engine *js, uint32_t level, const char *text, size_t len) {
    breact_port_log(js->port, level, (const uint8_t *)text, len);
}

/* Takes `error`. */
static void log_error(Engine *js, JSValue error) {
    if (breact_port_is_closing(js->port)) { /* It was interrupted. */
        JS_FreeValue(js->ctx, error);
        return;
    }
    size_t len;
    const char *text = JS_ToCStringLen(js->ctx, &len, error);
    if (text) log_text(js, LOG_EXCEPTION, text, len);
    else log_text(js, LOG_EXCEPTION, "an error without text", 21);
    JS_FreeCString(js->ctx, text);
    if (JS_IsError(error)) {
        JSValue stack = JS_GetPropertyStr(js->ctx, error, "stack");
        const char *lines = JS_IsString(stack) ? JS_ToCStringLen(js->ctx, &len, stack) : NULL;
        if (lines && len > 0) log_text(js, LOG_EXCEPTION, lines, len);
        JS_FreeCString(js->ctx, lines);
        JS_FreeValue(js->ctx, stack);
    }
    JS_FreeValue(js->ctx, error);
    JS_FreeValue(js->ctx, JS_GetException(js->ctx)); /* Reading the text can throw too. */
}

static void log_exception(Engine *js) { log_error(js, JS_GetException(js->ctx)); }

static void track_rejection(JSContext *ctx, JSValueConst promise, JSValueConst reason, bool is_handled, void *opaque) {
    Engine *js = opaque;
    if (!is_handled) {
        Task *task = new_task(ctx, promise, 1, &reason);
        if (task) append(&js->rejections, task);
        else JS_FreeValue(ctx, JS_GetException(ctx));
        return;
    }
    for (Task *task = js->rejections.first; task; task = task->next) {
        if (JS_IsStrictEqual(ctx, task->callback, promise)) {
            cancel(ctx, &js->rejections, task->id);
            return;
        }
    }
}

/* Also logs the promises that are rejected and that nothing handles, each when no microtask is left. */
static void run_microtasks(Engine *js) {
    for (;;) {
        JSContext *ctx;
        int ran;
        while (!breact_port_is_closing(js->port) && (ran = JS_ExecutePendingJob(js->rt, &ctx)) != 0) {
            if (ran < 0) log_exception(js);
        }
        Task *task = take_first(&js->rejections);
        if (!task) return;
        log_error(js, JS_DupValue(js->ctx, task->argv[0])); /* Can run JavaScript, and so add microtasks. */
        free_task(js->ctx, task);
    }
}

/* Takes `result`. */
static void finish(Engine *js, JSValue result) {
    if (JS_IsException(result)) log_exception(js);
    else JS_FreeValue(js->ctx, result);
    run_microtasks(js);
}

/* An endless script must not keep the runtime from closing. */
static int interrupt(JSContext *ctx, void *opaque) {
    (void)ctx;
    return breact_port_is_closing(((Engine *)opaque)->port);
}

/* ---------- The event loop's functions. QuickJS has queueMicrotask and performance.now ---------- */

#define NATIVE(name) static JSValue name(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv)

static int needs_function(JSContext *ctx, JSValueConst value) {
    if (JS_IsFunction(ctx, value)) return 0;
    JS_ThrowTypeError(ctx, "the callback is not a function");
    return -1;
}

NATIVE(set_timeout) {
    (void)self;
    Engine *js = engine_of(ctx);
    double delay_ms = 0;
    if (needs_function(ctx, argv[0])) return JS_EXCEPTION;
    if (argc > 1 && JS_ToFloat64(ctx, &delay_ms, argv[1])) return JS_EXCEPTION;
    if (!(delay_ms > 0)) delay_ms = 0;
    if (delay_ms > INT32_MAX) delay_ms = 0; /* As in browsers. */
    int extra = argc > 2 ? argc - 2 : 0;
    Task *task = new_task(ctx, argv[0], extra, argv + argc - extra);
    if (!task) return JS_EXCEPTION;
    task->due_ns = breact_port_now() + (uint64_t)(delay_ms * 1e6);
    if (!js->timers.last || js->timers.last->due_ns <= task->due_ns) append(&js->timers, task);
    else {
        Task **at = &js->timers.first;
        while ((*at)->due_ns <= task->due_ns) at = &(*at)->next;
        task->next = *at;
        *at = task;
    }
    return JS_NewInt64(ctx, task->id);
}

NATIVE(clear_timeout) {
    (void)self, (void)argc;
    int64_t id;
    if (JS_ToInt64(ctx, &id, argv[0])) return JS_EXCEPTION;
    cancel(ctx, &engine_of(ctx)->timers, id);
    return JS_UNDEFINED;
}

NATIVE(request_animation_frame) {
    (void)self, (void)argc;
    if (needs_function(ctx, argv[0])) return JS_EXCEPTION;
    Task *task = new_task(ctx, argv[0], 0, NULL);
    if (!task) return JS_EXCEPTION;
    Engine *js = engine_of(ctx);
    if (!js->frames.first) breact_port_want_frame(js->port); /* Once for all callbacks of a frame. */
    append(&js->frames, task);
    return JS_NewInt64(ctx, task->id);
}

NATIVE(cancel_animation_frame) {
    (void)self, (void)argc;
    Engine *js = engine_of(ctx);
    int64_t id;
    if (JS_ToInt64(ctx, &id, argv[0])) return JS_EXCEPTION;
    if (!cancel(ctx, &js->frames, id)) cancel(ctx, &js->frame, id);
    return JS_UNDEFINED;
}

/* A real task, not a microtask, so React's scheduler lets everything else run in between. */
NATIVE(post_port_message) {
    (void)self, (void)argc;
    Task *task = new_task(ctx, argv[0], 1, argv + 1);
    if (!task) return JS_EXCEPTION;
    append(&engine_of(ctx)->messages, task);
    return JS_UNDEFINED;
}

static JSValue console_log(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv, int level) {
    (void)self;
    JSValue separator = JS_NewString(ctx, " ");
    JSValue parts = JS_NewArray(ctx);
    for (int i = 0; i < argc; i++) {
        JSValue text = JS_IsSymbol(argv[i]) ? JS_NewString(ctx, "a symbol") : JS_ToString(ctx, argv[i]);
        if (JS_IsException(text) || JS_SetPropertyUint32(ctx, parts, (uint32_t)i, text) < 0) goto fail;
    }
    JSAtom join = JS_NewAtom(ctx, "join");
    JSValue line = JS_Invoke(ctx, parts, join, 1, &separator);
    JS_FreeAtom(ctx, join);
    size_t len;
    const char *text = JS_IsException(line) ? NULL : JS_ToCStringLen(ctx, &len, line);
    JS_FreeValue(ctx, line);
    if (!text) goto fail;
    log_text(engine_of(ctx), (uint32_t)level, text, len);
    JS_FreeCString(ctx, text);
    JS_FreeValue(ctx, parts);
    JS_FreeValue(ctx, separator);
    return JS_UNDEFINED;
fail:
    JS_FreeValue(ctx, parts);
    JS_FreeValue(ctx, separator);
    return JS_EXCEPTION;
}

/* ---------- The lane's functions. Their types are in packages/reconciler/src/native-transport.ts ---------- */

/* Reads a u32 and up to three u64 as BigInt, so that no counter loses bits. */
typedef struct Ids {
    uint32_t root_id;
    uint64_t rest[3];
} Ids;

/* Takes `read`, which is what `value` became. QuickJS wraps a number that does not fit. */
static int check_fits(JSContext *ctx, JSValue read, JSValueConst value) {
    bool fits = JS_IsStrictEqual(ctx, read, value);
    JS_FreeValue(ctx, read);
    if (fits) return 0;
    JS_ThrowRangeError(ctx, "not an id or a counter of the lane");
    return -1;
}

static int read_ids(JSContext *ctx, JSValueConst *argv, int counters, Ids *ids) {
    if (JS_ToUint32(ctx, &ids->root_id, argv[0])) return -1;
    if (check_fits(ctx, JS_NewUint32(ctx, ids->root_id), argv[0])) return -1;
    for (int i = 0; i < counters; i++) {
        if (JS_ToBigUint64(ctx, &ids->rest[i], argv[1 + i])) return -1;
        if (check_fits(ctx, JS_NewBigUint64(ctx, ids->rest[i]), argv[1 + i])) return -1;
    }
    return 0;
}

static uint8_t *read_bytes(JSContext *ctx, JSValueConst value, size_t *len) {
    return JS_GetUint8Array(ctx, len, value);
}

/* For bytes that the host writes. JavaScript can make a buffer that must never change. */
static uint8_t *writable_bytes(JSContext *ctx, JSValueConst value, size_t *len) {
    uint8_t *bytes = read_bytes(ctx, value, len);
    if (!bytes) return NULL;
    JSValue buffer = JS_GetTypedArrayBuffer(ctx, value, NULL, NULL, NULL);
    bool immutable = JS_IsImmutableArrayBuffer(buffer) > 0;
    JS_FreeValue(ctx, buffer);
    if (!immutable) return bytes;
    JS_ThrowTypeError(ctx, "the buffer is immutable");
    return NULL;
}

NATIVE(lane_listen) {
    (void)self, (void)argc;
    Ids ids;
    if (read_ids(ctx, argv, 1, &ids)) return JS_EXCEPTION;
    if (JS_IsUndefined(engine_of(ctx)->receiver)) return JS_ThrowTypeError(ctx, "nothing receives messages");
    breact_port_listen(engine_of(ctx)->port, ids.root_id, ids.rest[0]);
    return JS_UNDEFINED;
}

NATIVE(lane_send_chunk) {
    (void)self, (void)argc;
    Ids ids;
    size_t len;
    if (read_ids(ctx, argv, 3, &ids)) return JS_EXCEPTION;
    uint8_t *frame = read_bytes(ctx, argv[4], &len);
    if (!frame) return JS_EXCEPTION;
    breact_port_send_chunk(engine_of(ctx)->port, ids.root_id, ids.rest[0], ids.rest[1], ids.rest[2], frame, len);
    return JS_UNDEFINED;
}

NATIVE(lane_abort) {
    (void)self, (void)argc;
    Ids ids;
    if (read_ids(ctx, argv, 3, &ids)) return JS_EXCEPTION;
    breact_port_abort(engine_of(ctx)->port, ids.root_id, ids.rest[0], ids.rest[1], ids.rest[2]);
    return JS_UNDEFINED;
}

NATIVE(lane_resync) {
    (void)self, (void)argc;
    Ids ids;
    if (read_ids(ctx, argv, 2, &ids)) return JS_EXCEPTION;
    breact_port_resync(engine_of(ctx)->port, ids.root_id, ids.rest[0], ids.rest[1]);
    return JS_UNDEFINED;
}

NATIVE(lane_present) {
    (void)self, (void)argc;
    size_t len;
    uint8_t *frame = read_bytes(ctx, argv[0], &len);
    if (!frame) return JS_EXCEPTION;
    if (!breact_port_present(engine_of(ctx)->port, frame, len)) return JS_ThrowTypeError(ctx, "not a request to present");
    return JS_UNDEFINED;
}

NATIVE(lane_measure) {
    (void)self, (void)argc;
    size_t len, cap;
    uint8_t *frame = read_bytes(ctx, argv[0], &len);
    uint8_t *reply = frame ? writable_bytes(ctx, argv[1], &cap) : NULL;
    if (!reply) return JS_EXCEPTION;
    uint32_t written = breact_port_measure(engine_of(ctx)->port, frame, len, reply, cap);
    if (written == 0) return JS_ThrowTypeError(ctx, "not a request to measure, or no room for the reply");
    return JS_NewUint32(ctx, written);
}

NATIVE(lane_close) {
    (void)self, (void)argc;
    Ids ids;
    if (read_ids(ctx, argv, 1, &ids)) return JS_EXCEPTION;
    breact_port_close(engine_of(ctx)->port, ids.root_id, ids.rest[0]);
    return JS_UNDEFINED;
}

NATIVE(lane_read) {
    (void)self, (void)argc;
    size_t cap;
    uint8_t *inbox = writable_bytes(ctx, argv[0], &cap);
    if (!inbox) return JS_EXCEPTION;
    return JS_NewUint32(ctx, breact_port_read(engine_of(ctx)->port, inbox, cap));
}

NATIVE(lane_on_messages) {
    (void)self, (void)argc;
    Engine *js = engine_of(ctx);
    if (needs_function(ctx, argv[0])) return JS_EXCEPTION;
    JSValue old = js->receiver;
    js->receiver = JS_DupValue(ctx, argv[0]);
    JS_FreeValue(ctx, old);
    return JS_UNDEFINED;
}

/* ---------- Opening and closing ---------- */

static const JSCFunctionListEntry GLOBALS[] = {
    JS_CFUNC_DEF("setTimeout", 1, set_timeout),
    JS_CFUNC_DEF("clearTimeout", 1, clear_timeout),
    JS_CFUNC_DEF("requestAnimationFrame", 1, request_animation_frame),
    JS_CFUNC_DEF("cancelAnimationFrame", 1, cancel_animation_frame),
};

static const JSCFunctionListEntry CONSOLE[] = {
    JS_CFUNC_MAGIC_DEF("log", 0, console_log, LOG_INFO),
    JS_CFUNC_MAGIC_DEF("info", 0, console_log, LOG_INFO),
    JS_CFUNC_MAGIC_DEF("debug", 0, console_log, LOG_INFO),
    JS_CFUNC_MAGIC_DEF("warn", 0, console_log, LOG_WARNING),
    JS_CFUNC_MAGIC_DEF("error", 0, console_log, LOG_ERROR),
};

static const JSCFunctionListEntry LANE[] = {
    JS_CFUNC_DEF("listen", 2, lane_listen),
    JS_CFUNC_DEF("sendChunk", 5, lane_send_chunk),
    JS_CFUNC_DEF("abortCommit", 4, lane_abort),
    JS_CFUNC_DEF("resync", 3, lane_resync),
    JS_CFUNC_DEF("present", 1, lane_present),
    JS_CFUNC_DEF("measure", 2, lane_measure),
    JS_CFUNC_DEF("close", 2, lane_close),
    JS_CFUNC_DEF("read", 1, lane_read),
    JS_CFUNC_DEF("onMessages", 1, lane_on_messages),
};

static const char MESSAGE_CHANNEL[] =
    "(post => {\n"
    "  class MessagePort {\n"
    "    onmessage = null;\n"
    "    postMessage(data) { if (this.peer) post(this.peer, data); }\n"
    "    close() { if (this.peer) this.peer.peer = null; this.peer = null; }\n"
    "    deliver(data) { this.onmessage?.({ data, target: this }); }\n"
    "  }\n"
    "  globalThis.MessageChannel = class MessageChannel {\n"
    "    constructor() {\n"
    "      this.port1 = new MessagePort();\n"
    "      this.port2 = new MessagePort();\n"
    "      this.port1.peer = this.port2;\n"
    "      this.port2.peer = this.port1;\n"
    "    }\n"
    "  };\n"
    "})";

#define COUNT(list) ((int)(sizeof(list) / sizeof(*(list))))

static int add_object(JSContext *ctx, JSValueConst global, const char *name, const JSCFunctionListEntry *list, int count) {
    JSValue object = JS_NewObject(ctx);
    if (JS_IsException(object)) return -1;
    if (JS_SetPropertyFunctionList(ctx, object, list, count)) {
        JS_FreeValue(ctx, object);
        return -1;
    }
    return JS_SetPropertyStr(ctx, global, name, object) < 0 ? -1 : 0;
}

static int add_globals(JSContext *ctx) {
    JSValue global = JS_GetGlobalObject(ctx);
    int failed = JS_SetPropertyFunctionList(ctx, global, GLOBALS, COUNT(GLOBALS)) ||
                 add_object(ctx, global, "console", CONSOLE, COUNT(CONSOLE)) ||
                 add_object(ctx, global, "bloodLane", LANE, COUNT(LANE));
    JS_FreeValue(ctx, global);
    if (failed) return -1;
    JSValue setup = JS_Eval(ctx, MESSAGE_CHANNEL, sizeof(MESSAGE_CHANNEL) - 1, "<breact>", JS_EVAL_TYPE_GLOBAL);
    JSValue post = JS_NewCFunction(ctx, post_port_message, "post", 2);
    JSValue done = JS_Call(ctx, setup, JS_UNDEFINED, 1, &post);
    failed = JS_IsException(done);
    JS_FreeValue(ctx, done);
    JS_FreeValue(ctx, post);
    JS_FreeValue(ctx, setup);
    return failed;
}

uint64_t breact_js_open(uint64_t port, uint64_t stack_bytes, uint64_t memory_limit, uint64_t setup) {
    Engine *js = calloc(1, sizeof(Engine));
    if (!js) return 0;
    js->port = port;
    js->receiver = JS_UNDEFINED;
    js->rt = JS_NewRuntime();
    if (js->rt) {
        JS_SetMaxStackSize(js->rt, stack_bytes);
        if (memory_limit > 0) JS_SetMemoryLimit(js->rt, memory_limit);
        JS_SetInterruptHandler(js->rt, interrupt, js);
        JS_SetHostPromiseRejectionTracker(js->rt, track_rejection, js);
        js->ctx = JS_NewContext(js->rt);
    }
    if (js->ctx) {
        JS_SetContextOpaque(js->ctx, js);
        if (!add_globals(js->ctx)) {
            if (setup) ((void (*)(JSContext *))(uintptr_t)setup)(js->ctx);
            return (uint64_t)(uintptr_t)js;
        }
    }
    breact_js_close((uint64_t)(uintptr_t)js);
    return 0;
}

void breact_js_close(uint64_t handle) {
    Engine *js = engine_at(handle);
    if (js->ctx) {
        JS_FreeValue(js->ctx, js->receiver);
        clear(js->ctx, &js->timers);
        clear(js->ctx, &js->messages);
        clear(js->ctx, &js->frames);
        clear(js->ctx, &js->frame);
        clear(js->ctx, &js->rejections);
        JS_FreeContext(js->ctx);
    }
    if (js->rt) JS_FreeRuntime(js->rt);
    free(js->output);
    free(js);
}

/* ---------- One turn ---------- */

uint64_t breact_js_turn(uint64_t handle, int32_t has_messages) {
    Engine *js = engine_at(handle);
    JSContext *ctx = js->ctx;
    run_microtasks(js);
    if (has_messages) {
        JSValue receiver = JS_DupValue(ctx, js->receiver); /* It can replace itself while it runs. */
        finish(js, JS_Call(ctx, receiver, JS_UNDEFINED, 0, NULL));
        JS_FreeValue(ctx, receiver);
    }
    if (js->timers.first && js->timers.first->due_ns <= breact_port_now()) {
        Task *task = take_first(&js->timers);
        finish(js, JS_Call(ctx, task->callback, JS_UNDEFINED, task->argc, task->argv));
        free_task(ctx, task);
    }
    Task *task = take_first(&js->messages);
    if (task) {
        JSAtom deliver = JS_NewAtom(ctx, "deliver");
        finish(js, JS_Invoke(ctx, task->callback, deliver, task->argc, task->argv));
        JS_FreeAtom(ctx, deliver);
        free_task(ctx, task);
    }
    if (js->messages.first) return 0;
    if (!js->timers.first) return UINT64_MAX;
    uint64_t now = breact_port_now();
    return js->timers.first->due_ns > now ? js->timers.first->due_ns - now : 0;
}

void breact_js_frame(uint64_t handle) {
    Engine *js = engine_at(handle);
    if (!js->frames.first) return;
    JSValue now = JS_Eval(js->ctx, "performance.now()", 17, "<breact>", JS_EVAL_TYPE_GLOBAL);
    if (JS_IsException(now)) { /* Such as without memory. The callbacks stay for the next frame. */
        finish(js, now);
        breact_port_want_frame(js->port);
        return;
    }
    js->frame = js->frames; /* A callback that asks for another gets the next frame. */
    js->frames = (TaskList){0};
    Task *task;
    while ((task = take_first(&js->frame))) {
        finish(js, JS_Call(js->ctx, task->callback, JS_UNDEFINED, 1, &now));
        free_task(js->ctx, task);
    }
    JS_FreeValue(js->ctx, now); /* A script can replace `performance`, so this can be an object. */
}

void breact_js_wake(uint64_t function, uint64_t arg) { ((void (*)(uint64_t))(uintptr_t)function)(arg); }

/* ---------- Scripts and bytecode ---------- */

/* Bytecode only fits the exact engine that wrote it, and QuickJS does not check it. The head finds a
 * file of another build and a damaged one. It does not make a file from a stranger safe. */
#define HEAD_BYTES 20u
#define BYTECODE_FORMAT 2u

static void write_u32(uint8_t *at, uint32_t value) {
    for (int i = 0; i < 4; i++) at[i] = (uint8_t)(value >> (8 * i));
}

static void write_head(uint8_t *head, const uint8_t *body, size_t len) {
    const uint16_t probe = 1;
    uint32_t hash = 2166136261u;
    for (size_t i = 0; i < len; i++) hash = (hash ^ body[i]) * 16777619u;
    memcpy(head, "BRBC", 4);
    head[4] = BYTECODE_FORMAT;
    head[5] = QJS_VERSION_MAJOR;
    head[6] = QJS_VERSION_MINOR;
    head[7] = QJS_VERSION_PATCH;
    head[8] = sizeof(void *);
    head[9] = *(const uint8_t *)&probe;
    head[10] = head[11] = 0;
    write_u32(head + 12, (uint32_t)len);
    write_u32(head + 16, hash);
}

/* JS_Eval needs both to end with a zero. */
static JSValue eval(Engine *js, const uint8_t *name, size_t name_len, const uint8_t *source, size_t len, int flags) {
    char *text = js_malloc(js->ctx, name_len + 1 + len + 1);
    if (!text) return JS_EXCEPTION;
    memcpy(text, name, name_len);
    text[name_len] = 0;
    char *code = text + name_len + 1;
    memcpy(code, source, len);
    code[len] = 0;
    JSValue result = JS_Eval(js->ctx, code, len, text, JS_EVAL_TYPE_GLOBAL | flags);
    js_free(js->ctx, text);
    return result;
}

void breact_js_run_source(uint64_t handle, const uint8_t *name, size_t name_len, const uint8_t *source, size_t len) {
    Engine *js = engine_at(handle);
    finish(js, eval(js, name, name_len, source, len, 0));
}

void breact_js_run_bytecode(uint64_t handle, const uint8_t *data, size_t len) {
    Engine *js = engine_at(handle);
    uint8_t head[HEAD_BYTES];
    if (len >= HEAD_BYTES) write_head(head, data + HEAD_BYTES, len - HEAD_BYTES);
    if (len < HEAD_BYTES || memcmp(head, data, HEAD_BYTES)) {
        static const char message[] = "the bytecode is damaged, or from another build of QuickJS";
        log_text(js, LOG_EXCEPTION, message, sizeof(message) - 1);
        return;
    }
    JSValue code = JS_ReadObject(js->ctx, data + HEAD_BYTES, len - HEAD_BYTES, JS_READ_OBJ_BYTECODE);
    finish(js, JS_IsException(code) ? code : JS_EvalFunction(js->ctx, code));
}

static void keep_output(Engine *js, const void *bytes, size_t len, size_t head) {
    js->output = malloc(head + len);
    if (!js->output) return;
    js->output_len = head + len;
    memcpy(js->output + head, bytes, len);
    if (head) write_head(js->output, js->output + head, len);
}

int32_t breact_js_compile(uint64_t handle, const uint8_t *name, size_t name_len, const uint8_t *source, size_t len) {
    Engine *js = engine_at(handle);
    JSContext *ctx = js->ctx;
    JSValue code = eval(js, name, name_len, source, len, JS_EVAL_FLAG_COMPILE_ONLY);
    size_t body_len;
    uint8_t *body = JS_IsException(code) ? NULL
        : JS_WriteObject(ctx, &body_len, code, JS_WRITE_OBJ_BYTECODE | JS_WRITE_OBJ_STRIP_SOURCE);
    JS_FreeValue(ctx, code);
    if (body) {
        keep_output(js, body, body_len, HEAD_BYTES);
        js_free(ctx, body);
        return js->output != NULL;
    }
    JSValue error = JS_GetException(ctx);
    size_t text_len;
    const char *text = JS_ToCStringLen(ctx, &text_len, error);
    if (text) keep_output(js, text, text_len, 0);
    JS_FreeCString(ctx, text);
    JS_FreeValue(ctx, error);
    return 0;
}

uint64_t breact_js_output_len(uint64_t js) { return engine_at(js)->output_len; }

void breact_js_take_output(uint64_t js, uint8_t *out, size_t len) {
    if (len > 0) memcpy(out, engine_at(js)->output, len);
}
