/* The event loop of a window, without the window: it sleeps until something calls its wake. */
#ifndef PAGE_CHECK_LOOP_H
#define PAGE_CHECK_LOOP_H

#include <stdint.h>

/* The address of `void wake(uint64_t arg)`. It notes that `arg` came. */
uint64_t page_check_wake(void);

/* Sleeps until the next wake, but not longer than `most_ms`. Returns its argument, or 0 without one. */
uint64_t page_check_sleep(uint32_t most_ms);

/* A clock that stands still until `pass`. Only one thread uses it. */
uint64_t page_check_now_us(void);
void page_check_pass(uint64_t us);

/* The clock is at 0 again, and no wake came yet. Only without a runtime. */
void page_check_reset(void);

/* Milliseconds of a real clock that only goes forward. */
uint64_t page_check_real_ms(void);

#endif
