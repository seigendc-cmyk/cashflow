---
chapter: data.file
part: Your data
title: The data file and several computers
---

## Saving to a data file
<!-- id: data-file | screens: data | keywords: data file, sqlite, save, reconnect, OneDrive, Google Drive -->
LedgerFlow keeps your data in the browser and, once you link one, in a `.sqlite` **data file** too. Every change is written to the file straight away.

[[Show me: data-file-card | Create a data file here, or open one you already have.]]

- **Create data file…** starts a new file with today's data.
- **Open existing data file…** links a file made earlier, on this computer or another.
- **Stop saving to this file** unlinks it; the file stays where it is.

After the browser restarts, choose **Reconnect** once. Saving needs Chrome or Edge on a computer.

[[Go: data]]

## Using several computers
<!-- id: several-computers | screens: | keywords: two computers, sync, OneDrive, conflict, which copy -->
Use the same data on several computers, one at a time:

1. On the first computer, create the data file inside your OneDrive or Google Drive folder.
2. On each other computer, wait for it to sync, then choose **Open existing data file…**.

LedgerFlow checks the file before every save, and loads changes from the other computer when you come back to the app (and every 20 seconds while it is in front).

If both computers changed the data, it asks **Which copy do you want to keep?** and keeps the other as a safety copy.

[[Go: data]]
