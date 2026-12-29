# ADR 0017: Message sync and encrypted cache on the phone

- Status: Proposed in the pull request of #115; accepted with it. Amended in #138 (rules 8, 9, 15, 16 and 17), #139
  (rules 15 and 18), #116 (rules 8, 13 and 15) and #152 (rule 17)
- Date: 2026-12-22
- Issues: #115 (thread list and thread view), epic #109; used by #116 (notifications, ADR 0020) and #138 (writing)
- Elaborates: ADR 0014 (the relay and its cursor), ADR 0016 (`:core` and `:app`, Keystore, one use of OkHttp)

## Context

The phone shows the messages of several PCs, also while a PC is off. Message text is private, so what is kept on
the phone must be encrypted, with a key that needs no fingerprint. A PC can hold thousands of messages of up to
100 KB. The relay has no thread filter, does not announce removed messages, and its cursor may become unknown.
Everything except the Keystore must be testable on a plain JVM, and no library may be added.

## Options

| Question | Option | For | Against |
|---|---|---|---|
| Storage | A. One encrypted file per PC, always written as a whole | Messages and cursor always fit together; removing a PC deletes one file | Each change rewrites the file (usually 1 to 3 MB). |
| | B. One encrypted file per message | Small writes | Up to 2,000 files per PC; messages and cursor can disagree after a crash. |
| | C. Android's SQLite with encrypted columns | Small writes | Only runs on Android, so none of it can be tested on the JVM. |
| Encryption | A. The Keystore key encrypts the messages | One key | The Keystore is slow for megabytes and wants the whole text at once; not testable without a phone. |
| | B. A random data key per file encrypts the messages; the Keystore key encrypts only the data key | Fast, message by message, and tested on the JVM with the real cipher | Two steps. |
| Where the sync rules live | A. In the screen model | Fewer classes | #116 needs the same sync without a screen. |
| | B. In a class of its own | Shared by #115, #116 and #138 | One more class. |

## Decision

A for the storage, B for the encryption, B for the sync.

### Cache file

1. One file per PC, `messages/<PC id>.bin` in the app's no-backup folder:

   | Part | Content |
   |---|---|
   | Start | `HQM1` (4 bytes) |
   | Data key | length (1 byte) and IV; length (2 bytes) and ciphertext of the 32-byte data key, sealed by the Keystore key |
   | Record 0 | the header as JSON: `{"machineId","cursor","updatedAt","count"}` |
   | Records 1 to `count` | one message each, as JSON, oldest first |

   A record is its length (4 bytes, big endian) and its AES-256-GCM ciphertext with a 16-byte tag.
2. Every write of the file makes a **new** random data key. The nonce of a record is its number as 12 bytes, big
   endian. Because a data key is never used for a second file, no nonce repeats.
3. Each record is bound to `message-cache:<PC id>` as additional data. Nonce, `count` and this binding mean that
   records cannot be reordered, left out, or moved to another PC without being noticed.
4. The Keystore key has its own alias (`message-cache`), apart from the key of the read keys, and needs no
   fingerprint. If it is replaced, the caches are loaded again and the read keys stay.
5. The file is replaced atomically. Any problem while reading it (other start, wrong length, failed decryption,
   unknown JSON) means "no cache": the file is deleted and the messages are loaded again. The start `HQM1` changes
   when the format changes; there is no migration.
6. A PC's file is deleted when the PC is removed, when its address changes and when its PC id changes. Files
   without a stored PC, and temporary files, are deleted when the app starts.
7. Kept per PC: every open question, plus the newest 2,000 messages. To protect the phone's memory, the kept text is
   limited to 16 million characters per PC: above that the oldest messages go first, never an open question.
   Deleted messages are not kept.

### Sync

8. `MessageSync` in `:core` runs one loop per PC while the app is visible or the notification service runs (#116). A
   loop asks `/info`, then loads what is missing, then asks `/presence` and long-polls `/events` in turns. `/presence` is
   asked only while the app is visible.
   The screens and the service use the same `MessageSync` object in the same process, so there is never a second loop for
   a PC. When the app is opened, or the network changes while the notification service runs (only the service notices
   that), the running loops start again from the top, which ends a poll on a dead connection and resets the back-off.
   A loop whose key was not accepted since it last started from the top keeps
   its request in flight, because the relay would count a wrong key twice (it locks after 5); its back-off is reset and
   a pause between two requests ends at once. A loop that ended after a rejected key stays ended, and a locked one
   still waits for the end of the lock. When the app is left, the loops go on for the service, or end without it.
   The relay counts every wrong key, so the status check and the loop share the first request to a PC (#138): while the
   check or the loop's `/info` is running, the other one waits and takes over what it found out. A loop that takes over
   a successful check still asks `/info` once, to learn which PC it is; that costs no attempt, because the key was just
   accepted. After a rejected key or a lock it sends nothing. A new address or read key is tried by the status check
   first; the loop starts after it.
9. The messages may be ahead of the stored cursor, never behind it. A cursor is stored only together with the
   messages it covers; taking the same change twice has no effect. So a crash or a cancelled loop loses nothing.
   For the same reason a write that the relay confirmed is applied to the messages at once (#138); the relay's own
   version replaces it with the next change.
10. A full load takes the cursor of the first `/messages` page (it belongs to the same snapshot as that page) and
    keeps it for the next `/events`. The file is replaced only when the load is complete.
11. A full load is made without a stored cursor, after `"reset": true`, when the relay refuses the cursor (400), when
    an `/events` answer is over the size limit, and on "Refresh".
12. No answer may be larger than 16 MB; the limit counts bytes while reading. A `/messages` page over it is asked again
    with half the size; a single message over it is left out.
13. 401 ends the loop of that PC until the owner acts; 429 pauses it until the lock ends (ADR 0016, section 4). Other
    failures are repeated after 5 s, doubled up to 60 s while the app is visible and up to 5 minutes in the background
    (#116). The wait is 5 s again after a success, after a change of the network and when the app is opened. No change
    of network or screen makes a request to a PC that rejected the key or is locked.
14. The PC id from `/info` is part of the cache header. Of several entries with one id only the first in the stored
    list is synced and shown. A relay without `/info` or `/presence` (404) works without these features.
15. Reading and writing stay apart: `MessageSync` and `MessagesModel` do not know `RelayWriter`, and the interface
    they use for the relay has only `GET` calls. Writing is in `WriteModel` (#138), which tells the sync what was confirmed
    and asks it to read a PC again. Screens call `WriteModel`, never `RelayWriter`.
    `SessionsModel` (#139) does the same for sessions. `NotifyModel` (#116) only reads the state of the sync; it knows
    neither `RelayWriter` nor the vault of the write codes.

### Privacy of text in memory

16. Message texts, choices, answers and previews are of the type `PrivateText`, whose `toString` is `***`. So no state
    object, test failure or exception text can show them by accident. Typed text and the texts in `WriteRequest` are
    `PrivateText` as well (#138).
17. A thread stays open without messages while it holds typed text or the result of a write (#138). While it holds
    typed text (not only spaces), "Messages" lists it first with "Not sent: <start of the text>" (#152).

### Sessions (#139)

18. `GET /starter` is read by `SessionsModel`, not by the loops: when the screen opens or the app comes back to it, with
    "Refresh", after a write, and every 5 s while a session is starting and the screen is visible. It is sent only to a
    PC that the sync has as connected, so a wrong key is never tried a second time. A failed read marks the list as
    old and makes the sync look at the PC again. The lists are kept in memory only.

## Consequences

- The Keystore part is one small class that already exists; the file format, the encryption and the sync rules are
  tested on the JVM.
- A change writes the whole file, but a missed write is harmless (rule 9).
- Messages that the PC removed as old (ADR 0014, rule 9) stay on the phone until the next full load.
- If the PC removes old messages between two pages of a load, a finished message can be missing until the next
  full load. New and changed ones are not affected.
- When the first of two entries for the same PC cannot be reached, the messages are shown as old even if the second one
  could be reached. The list of PCs shows "Same PC as", so the owner can remove or correct one.
- The green dot follows a listener with a delay of up to about 25 seconds, because `/presence` cannot be waited for.
- `:core` is a plain JVM module, so the build does not notice Java functions that Android 11 lacks (for example
  `InputStream.readNBytes`). Reviews must look for them.
- The session name rule exists twice: `normSession` in `tools/channel/relay.ts` and in `:core`. A change to one needs a
  change to the other.
- The drift check compares the cache format, the limits in rules 7, 12 and 13 and the session name rule with the code.
