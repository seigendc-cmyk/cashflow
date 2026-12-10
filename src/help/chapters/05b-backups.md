---
chapter: data.backups
part: Your data
title: Backups, the change log and restoring
---

## Automatic backups and the change log
<!-- id: backups-changelog | screens: | keywords: backup folder, change log, csv, excel, copies, keep -->
Choose a backup folder once, and after every change LedgerFlow saves a dated copy of all your data there, named `LedgerFlow-backup-date_time.sqlite`.

[[Show me: backup-folder-card | Choose the backup folder and how many copies to keep here.]]

- **Keep the newest** 20 to 500 copies (50 by default). Older copies are deleted.
- `LedgerFlow-change-log.csv` in the same folder gets one line per change: date and time, user, project, action, reference, statuses and amount. It opens in Excel and is never trimmed.

[[Go: data]]

## Restoring from a backup
<!-- id: restoring | screens: | keywords: restore, undo, backup, download, safety copy -->
**Restore from a backup** replaces **all** data in the app (projects, staff and settings) with the backup's contents.

1. Open **Data & backup**.
2. Choose **Restore from a backup** and pick a `.sqlite` backup file.
3. Confirm.

The data that was replaced is kept as the **Last replaced copy**; choose **Download** next to it if you need it back.

**Download a backup** saves a complete copy whenever you like, for example before a big change.

[[Go: data]]
