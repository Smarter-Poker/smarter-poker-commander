# Every tournament template has a break at least every two hours (2027-01-02)

The clock's Next Break tile showed `--:--` because the events on it had no breaks in their structure.

- `withScheduledBreaks` (commander-shared #256) adds a 15 minute break wherever play would pass 120 minutes.
  Existing breaks keep their place. 18 of the 50 built-in templates needed it.
- Every path that saves a template or opens an event from a room preset or imported template applies it.
- The Deep Stack starter structure ran three hours after its last break, so it has one more.
- The Club JAQK sample events had no breaks at all. They now break after every eighth 15 minute level, and run
  20 levels long so a next break is always ahead until the event rolls over.
- With no break left in the structure, the Next Break tile reads `None` instead of `--:--`.

A structure a director types for a single event is not changed.
