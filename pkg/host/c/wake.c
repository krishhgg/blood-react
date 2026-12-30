// Lets the poll of a window return, from any thread.
#include <stdint.h>

uint64_t blood_ui_post_event(uint64_t host, uint64_t kind, uint64_t mods, int64_t a, int64_t b);

// Blood numbers its own kinds of events from 1 and leaves those from 100 to us. It looks the window up by its
// number, so this does nothing after the window closed.
void breact_host_wake(uint64_t host) { (void)blood_ui_post_event(host, 100, 0, 0, 0); }

uint64_t breact_host_wake_address(void) { return (uint64_t)(uintptr_t)breact_host_wake; }

// Only for tests: calls the address as another library would.
void breact_host_drive_wake(uint64_t function, uint64_t argument) { ((void (*)(uint64_t))(uintptr_t)function)(argument); }
