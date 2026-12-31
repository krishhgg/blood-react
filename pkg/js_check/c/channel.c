/* Lets a script tell the host's thread what to do. One script runs at a time. */
#include "channel.h"

#include <errno.h>
#include <locale.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "../../../third_party/quickjs-ng/quickjs.h"

typedef struct {
    int32_t kind; /* 0 if there is none. */
    uint8_t *bytes;
    size_t len;
} Message;

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t changed = PTHREAD_COND_INITIALIZER;
static Message request; /* From the script. */
static Message answer;  /* From the host. */

/* The caller holds the lock. */
static void put(Message *message, int32_t kind, const void *bytes, size_t len) {
    free(message->bytes);
    message->bytes = malloc(len + 1);
    if (!message->bytes) abort();
    if (len) memcpy(message->bytes, bytes, len);
    message->kind = kind;
    message->len = len;
    pthread_cond_broadcast(&changed);
}

/* ---------- For the script ---------- */

static JSValue post(JSContext *ctx, int32_t kind, const void *bytes, size_t len) {
    pthread_mutex_lock(&lock);
    put(&request, kind, bytes, len);
    pthread_mutex_unlock(&lock);
    return JS_UNDEFINED;
}

/* hostLater(commands): the host runs them all in one call, once JavaScript waits in `sendChunk` or `measure`. */
static JSValue host_later(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    size_t len;
    const uint8_t *bytes = JS_GetUint8Array(ctx, &len, argv[0]);
    return bytes ? post(ctx, CHECK_LATER, bytes, len) : JS_EXCEPTION;
}

/* hostResult(): the lines of `hostLater`. */
static JSValue host_result(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    pthread_mutex_lock(&lock);
    while (!answer.kind) pthread_cond_wait(&changed, &lock);
    answer.kind = 0;
    JSValue text = JS_NewStringLen(ctx, (const char *)answer.bytes, answer.len);
    pthread_mutex_unlock(&lock);
    return text;
}

/* hostRun(commands): the host runs them now. Returns their lines. */
static JSValue host_run(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    size_t len;
    const uint8_t *bytes = JS_GetUint8Array(ctx, &len, argv[0]);
    if (!bytes) return JS_EXCEPTION;
    post(ctx, CHECK_RUN, bytes, len);
    return host_result(ctx, self, argc, argv);
}

/* hostDone(report): the script has ended. */
static JSValue host_done(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    size_t len;
    const char *text = JS_ToCStringLen(ctx, &len, argv[0]);
    if (!text) return JS_EXCEPTION;
    JSValue result = post(ctx, CHECK_DONE, text, len);
    JS_FreeCString(ctx, text);
    return result;
}

static void setup(JSContext *ctx) {
    static const JSCFunctionListEntry functions[] = {
        JS_CFUNC_DEF("hostRun", 1, host_run),
        JS_CFUNC_DEF("hostLater", 1, host_later),
        JS_CFUNC_DEF("hostResult", 0, host_result),
        JS_CFUNC_DEF("hostDone", 1, host_done),
    };
    JSValue global = JS_GetGlobalObject(ctx);
    JS_SetPropertyFunctionList(ctx, global, functions, 4);
    JS_FreeValue(ctx, global);
}

/* ---------- For the host ---------- */

uint64_t js_check_setup(void) { return (uint64_t)(uintptr_t)setup; }

uint32_t js_check_use_locale(void) {
    setlocale(LC_ALL, "");
    return (uint8_t)localeconv()->decimal_point[0];
}

int32_t js_check_wait(uint32_t most_seconds) {
    struct timespec end;
    clock_gettime(CLOCK_REALTIME, &end);
    end.tv_sec += most_seconds;
    pthread_mutex_lock(&lock);
    while (!request.kind && pthread_cond_timedwait(&changed, &lock, &end) != ETIMEDOUT) {}
    int32_t kind = request.kind;
    request.kind = 0;
    pthread_mutex_unlock(&lock);
    return kind;
}

uint64_t js_check_len(void) { return request.len; }

void js_check_take(uint8_t *out, size_t len) {
    if (len) memcpy(out, request.bytes, len);
}

void js_check_answer(const uint8_t *text, size_t len) {
    pthread_mutex_lock(&lock);
    put(&answer, 1, text, len);
    pthread_mutex_unlock(&lock);
}
