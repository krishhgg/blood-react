#ifndef BREACT_QJS_H
#define BREACT_QJS_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Status codes returned by breact_qjs_* C entry points. */
#define BREACT_OK                     0
#define BREACT_ERR_INVALID_ARG       -1
#define BREACT_ERR_OOM               -2
#define BREACT_ERR_THREAD_START      -3
#define BREACT_ERR_CLOSED            -4
#define BREACT_ERR_JS_EXCEPTION      -5
#define BREACT_ERR_TIMEOUT           -6
#define BREACT_ERR_INVALID_STATE     -7
#define BREACT_ERR_BYTECODE_VERSION  -8
#define BREACT_ERR_BYTECODE_INVALID  -9
#define BREACT_ERR_BUFFER_TOO_SMALL -10
#define BREACT_ERR_NOT_FOUND        -11

/* Explicit ownership states for the 3-buffer zero-copy commit pool. */
#define BREACT_BUF_RECYCLED              0u
#define BREACT_BUF_JS_OWNED              1u
#define BREACT_BUF_DETACHING_FOR_COMMIT  2u
#define BREACT_BUF_IN_FLIGHT_TO_UI       3u
#define BREACT_BUF_UI_OWNED              4u

#define BREACT_BUFFER_POOL_SIZE          3u

/* Events produced on the JS -> UI queue. */
#define BREACT_EV_NONE             0u
#define BREACT_EV_APPLY_COMMIT     1u
#define BREACT_EV_MEASURE_REQUEST  2u
#define BREACT_EV_PRESENT_AUTH     3u
#define BREACT_EV_CONSOLE          4u
#define BREACT_EV_TRACE            5u
#define BREACT_EV_EXCEPTION        6u
#define BREACT_EV_SHUTDOWN         7u

/* Synchronous Measure reply statuses. */
#define BREACT_MEASURE_OK          0u
#define BREACT_MEASURE_CLOSED      1u
#define BREACT_MEASURE_CANCELLED   2u

/* Console severity levels (carried in BreactEvent.commit_seq for BREACT_EV_CONSOLE). */
#define BREACT_CONSOLE_LOG         0u
#define BREACT_CONSOLE_WARN        1u
#define BREACT_CONSOLE_ERROR       2u

/* Built-in UI -> JS message kinds (app-defined kinds may use >= 100). */
#define BREACT_MSG_ROOT_CLOSED     1u
#define BREACT_MSG_ROOT_CANCELLED  BREACT_MSG_ROOT_CLOSED
#define BREACT_MSG_ROOT_RESIZED    2u

typedef struct BreactConfig {
    uint64_t os_stack_bytes;
    uint64_t js_max_stack_bytes;
    uint64_t memory_limit_bytes;
    uint32_t buffer_capacity;
    uint32_t raf_interval_ms;
} BreactConfig;

typedef struct BreactEvent {
    uint32_t kind;
    uint32_t root_id;
    uint64_t epoch;
    uint64_t commit_seq;
    uint64_t request_id;
    uint32_t node_id;
    uint32_t slot_id;
    uint64_t generation;
    uint32_t byte_len;
    uint32_t reserved;
} BreactEvent;

typedef struct BreactMetrics {
    float x;
    float y;
    float width;
    float height;
} BreactMetrics;

typedef struct BreactStats {
    uint64_t actual_os_stack_bytes;
    uint64_t js_max_stack_bytes;
    uint64_t js_thread_id;
    uint64_t total_acquires;
    uint64_t total_commits;
    uint64_t total_recycles;
    uint64_t total_gc_reclaims;
    uint64_t total_detach_commits;
    uint64_t total_pool_exhausted;
    uint64_t total_invalid_state_events;
    uint64_t total_macrotasks_run;
    uint64_t total_microtasks_drained;
    uint64_t total_measures_requested;
    uint64_t total_measures_completed;
    uint64_t total_measures_cancelled;
    uint64_t qjs_memory_used_bytes;
    uint64_t qjs_malloc_size_bytes;
    uint64_t qjs_obj_count;
    uint32_t slot_states[3];
    uint32_t pending_ui_events;
} BreactStats;

uint64_t breact_qjs_open(const BreactConfig *cfg, int32_t *out_err);
void breact_qjs_close(uint64_t handle);

int32_t breact_qjs_eval_script(
    uint64_t handle,
    const uint8_t *filename,
    size_t filename_len,
    const uint8_t *source,
    size_t source_len,
    uint8_t *out_buf,
    size_t out_cap,
    uint64_t *out_len
);

int32_t breact_qjs_compile_bytecode(
    uint64_t handle,
    const uint8_t *filename,
    size_t filename_len,
    const uint8_t *source,
    size_t source_len,
    uint8_t *out_buf,
    size_t out_cap,
    uint64_t *out_len
);

int32_t breact_qjs_eval_bytecode(
    uint64_t handle,
    const uint8_t *bytecode,
    size_t bytecode_len,
    uint8_t *out_buf,
    size_t out_cap,
    uint64_t *out_len
);

int32_t breact_qjs_take_overflow(
    uint64_t handle,
    uint8_t *out_buf,
    size_t out_cap,
    uint64_t *out_len
);

int32_t breact_qjs_post_message(
    uint64_t handle,
    uint32_t kind,
    uint32_t root_id,
    uint64_t epoch,
    uint64_t seq,
    const uint8_t *payload,
    size_t payload_len
);

int32_t breact_qjs_post_vsync(uint64_t handle, double timestamp_ms);

int32_t breact_qjs_poll_event(
    uint64_t handle,
    uint32_t timeout_ms,
    BreactEvent *out_ev,
    uint8_t *out_text,
    size_t out_text_cap,
    uint64_t *out_text_len
);

int32_t breact_qjs_read_ui_buffer(
    uint64_t handle,
    uint32_t slot_id,
    uint64_t generation,
    uint8_t *out_buf,
    size_t out_cap,
    uint64_t *out_len
);

int32_t breact_qjs_recycle_buffer(
    uint64_t handle,
    uint32_t slot_id,
    uint64_t generation
);

int32_t breact_qjs_reply_measure(
    uint64_t handle,
    uint64_t request_id,
    uint32_t status,
    const BreactMetrics *metrics
);

int32_t breact_qjs_cancel_root(
    uint64_t handle,
    uint32_t root_id,
    uint64_t epoch
);

int32_t breact_qjs_resize_root(
    uint64_t handle,
    uint32_t root_id,
    uint64_t old_epoch,
    uint64_t new_epoch
);

int32_t breact_qjs_run_gc(uint64_t handle);
int32_t breact_qjs_drain_idle(uint64_t handle, uint32_t timeout_ms);
int32_t breact_qjs_stats(uint64_t handle, BreactStats *out_stats);
uint32_t breact_qjs_engine_version(
    uint32_t *out_major,
    uint32_t *out_minor,
    uint32_t *out_patch
);

#ifdef __cplusplus
}
#endif

#endif /* BREACT_QJS_H */
