#include "loop.h"

#include <pthread.h>
#include <time.h>

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t woken = PTHREAD_COND_INITIALIZER;
static uint64_t came;

static void wake(uint64_t arg) {
    pthread_mutex_lock(&lock);
    came = arg;
    pthread_cond_signal(&woken);
    pthread_mutex_unlock(&lock);
}

uint64_t page_check_wake(void) { return (uint64_t)(uintptr_t)wake; }

uint64_t page_check_sleep(uint32_t most_ms) {
    struct timespec end;
    clock_gettime(CLOCK_REALTIME, &end);
    uint64_t ns = (uint64_t)end.tv_nsec + (uint64_t)most_ms * 1000000u;
    end.tv_sec += (time_t)(ns / 1000000000u);
    end.tv_nsec = (long)(ns % 1000000000u);
    pthread_mutex_lock(&lock);
    while (!came && pthread_cond_timedwait(&woken, &lock, &end) == 0) {}
    uint64_t arg = came;
    came = 0;
    pthread_mutex_unlock(&lock);
    return arg;
}

static uint64_t now_us;
uint64_t page_check_now_us(void) { return now_us; }
void page_check_pass(uint64_t us) { now_us += us; }

void page_check_reset(void) {
    now_us = 0;
    pthread_mutex_lock(&lock);
    came = 0;
    pthread_mutex_unlock(&lock);
}

uint64_t page_check_real_ms(void) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (uint64_t)now.tv_sec * 1000u + (uint64_t)now.tv_nsec / 1000000u;
}
