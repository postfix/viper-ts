// The limit of a test or of a child program that only guards against a hang. It is far above anything that a
// loaded computer can cause, so no result depends on it: what a test waits for is an event.
export const HANG_MS = 600_000;
