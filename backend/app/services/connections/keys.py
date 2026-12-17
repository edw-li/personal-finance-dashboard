"""The names and limits account connections share (2026-12-17 account connections spec §1, §4).

The app_settings keys of §4.8, and the spending preference beside them (2026-12-17 spending from
transactions spec §4.8): the two auto-record preferences are exported and restored like any
preference; the two run records describe what THIS server's job did, so the restore keeps this
server's (lifecycle/restore.py's RESTORE_PRESERVED_SETTINGS)."""

AUTO_RECORD_KEY = "connections_auto_record"
AUTO_RECORD_SPENDING_KEY = "connections_auto_record_spending"
LAST_SYNC_KEY = "connections_last_sync"
SYNC_RUNS_KEY = "connections_sync_runs"

# The run history keeps the newest ten records.
SYNC_RUNS_KEEP = 10

# Readings older than this are deleted by the daily job: two years covers every comparison
# the month proposal makes, with room to spare.
READING_RETENTION_DAYS = 730

# The change-log source of the job's own writes (recorder.py); every other source is a reader.
JOB_SOURCE = "scheduler"

# Plaid's Trial plan: ten Production logins for the life of the account. Removing one does not
# give the slot back, so the dashboard counts every one it ever created.
PLAID_ITEM_LIMIT = 10
