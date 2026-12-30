/* QuickJS-ng for one thread. Blood makes the thread, runs the event loop and owns the lane.
 * Nothing here locks or waits, and there are no globals. */
#ifndef BREACT_JS_H
#define BREACT_JS_H

#include <stddef.h>
#include <stdint.h>

/* ---------- What Blood calls, always on the thread that opened the engine ---------- */

/* `port` goes back to Blood in each call below. `setup` is 0 or a `void (*)(JSContext *)`, which can add
 * functions. Returns 0 if there is no memory. */
uint64_t breact_js_open(uint64_t port, uint64_t stack_bytes, uint64_t memory_limit, uint64_t setup);
void breact_js_close(uint64_t js);

/* Both log what the script throws. */
void breact_js_run_source(uint64_t js, const uint8_t *name, size_t name_len, const uint8_t *source, size_t source_len);
void breact_js_run_bytecode(uint64_t js, const uint8_t *data, size_t len);

/* Returns whether it worked. The output is the bytecode, or else the message of the error. */
int32_t breact_js_compile(uint64_t js, const uint8_t *name, size_t name_len, const uint8_t *source, size_t source_len);
uint64_t breact_js_output_len(uint64_t js);
void breact_js_take_output(uint64_t js, uint8_t *out, size_t len);

/* One turn of the event loop: the receiver of messages if there are any, then one timer that is due,
 * then one message of a MessageChannel. No kind can hold up another. Returns how many nanoseconds the next
 * turn can wait, or UINT64_MAX if only the host can bring more work. */
uint64_t breact_js_turn(uint64_t js, int32_t has_messages);

/* Runs the callbacks of requestAnimationFrame. */
void breact_js_frame(uint64_t js);

/* Calls `void function(uint64_t arg)`. */
void breact_js_wake(uint64_t function, uint64_t arg);

/* ---------- What Blood provides, in src/port_calls.blood ---------- */

uint64_t breact_port_now(void);
int32_t breact_port_is_closing(uint64_t port);
void breact_port_log(uint64_t port, uint32_t level, const uint8_t *text, size_t len);
void breact_port_want_frame(uint64_t port);
void breact_port_listen(uint64_t port, uint32_t root_id, uint64_t incarnation);
void breact_port_send_chunk(uint64_t port, uint32_t root_id, uint64_t incarnation, uint64_t epoch, uint64_t seq,
                            const uint8_t *frame, size_t len);
void breact_port_abort(uint64_t port, uint32_t root_id, uint64_t incarnation, uint64_t epoch, uint64_t seq);
void breact_port_resync(uint64_t port, uint32_t root_id, uint64_t incarnation, uint64_t epoch);
int32_t breact_port_present(uint64_t port, const uint8_t *frame, size_t len);
uint32_t breact_port_measure(uint64_t port, const uint8_t *frame, size_t len, uint8_t *reply, size_t reply_cap);
void breact_port_close(uint64_t port, uint32_t root_id, uint64_t incarnation);
/* Returns the length of the next message, or 0. If that is more than `cap`, nothing was copied. */
uint32_t breact_port_read(uint64_t port, uint8_t *inbox, size_t cap);

#endif
