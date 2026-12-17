/**
 * A timestamp outside the Date range (e.g. nanoseconds instead of milliseconds) cannot be formatted:
 * `Intl.DateTimeFormat#format` throws `RangeError: Invalid time value`.
 */
export const isValidTimestamp = (timestamp?: number): timestamp is number =>
  typeof timestamp === "number" && Number.isFinite(timestamp) && !Number.isNaN(new Date(timestamp).getTime());
