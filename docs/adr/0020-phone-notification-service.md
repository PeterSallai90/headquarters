# ADR 0020: Notification service of the phone app

- Status: Proposed in the pull request of #116; accepted with it.
- Date: 2026-12-29
- Issues: #116, epic #109
- Elaborates: D22, D23, ADR 0016 (app stack, storage), ADR 0017 (sync and cache; its rules 8, 13 and 15 are
  amended with this ADR)

## Context

The owner wants a notification when a session asks something, without opening the app, also after a restart of
the phone and after an app update. There is no push service and no new library, so the app itself has to keep
asking the PCs. The app runs on Android 11 to 16 with `targetSdk` 36. The facts about Android below were
checked on 2026-12-29 (links at the end).

## Options

| Question | Option | For | Against |
|---|---|---|---|
| Service type | A. `dataSync` | Fits the words | 6 hours a day; may not start at boot (Android 15). |
| | B. `remoteMessaging` | "Transfer text messages from one device to another"; no time limit is documented, not on the list of types barred at boot, no other condition | None found. |
| | C. `specialUse` | Same freedom | Only for work that no other type covers; needs a written reason. |
| | D. `connectedDevice` | Same freedom | Needs an unrelated permission, and Android refers messaging to B. |
| Staying awake | A. No wake lock | Saves battery | The phone may sleep with the screen off: waits and time limits stand still and a dead connection is not noticed. |
| | B. Partial wake lock while a PC is being asked | Simple; the 2 minutes of criterion 10 can be kept | Costs battery. |
| | C. Lock only for short work, alarms in between | Saves battery | In Doze at most one alarm in about 9 minutes; much more code. |
| Private text on the lock screen | A. `VISIBILITY_PRIVATE` with a public version | One line | Android uses the public version only if the phone's own setting hides sensitive content. With "show all content" the text is readable. |
| | B. A, and while the phone is locked the app posts only the text without content | Holds with every phone setting | The notification is posted again at each unlock, silently. |

## Decision

B in all three. B for the wake lock is to be measured on the phone (hand check of criterion 10).

### Service, permissions, components

1. `NotifyService`, a started foreground service of type `remoteMessaging`, not exported, `START_STICKY`. It calls
   `startForeground` first in every `onStartCommand`, before it reads anything. It is never stopped from outside: it
   ends itself when `NotifyModel.wanted` is false. (Stopping a service before its `startForeground` crashes the app.)
2. It runs only while notifications are switched on, at least one PC is stored and Android lets the app notify.
3. It is started when the app is opened, when the switch or the list of PCs changes, and by `StartReceiver`, for
   `BOOT_COMPLETED` and `MY_PACKAGE_REPLACED`. Android allows a start from the background in both cases. If Android
   refuses a start, nothing crashes and the screen says so; the next opening of the app tries again.
4. Permissions added: `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_REMOTE_MESSAGING`, `POST_NOTIFICATIONS` (asked for at
   the switch), `RECEIVE_BOOT_COMPLETED`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, `WAKE_LOCK`, `ACCESS_NETWORK_STATE`.
5. `MainActivity` stays the only exported component. A receiver that is not exported still gets Android's own
   broadcasts. `StartReceiver` accepts only its two actions and reads nothing else from the intent.
6. The receivers for screen, unlock and network are registered in code while the service runs.
7. The wake lock is partial, held only by the running service, and released while every PC has rejected the key.

### Before the first unlock

8. No component is `directBootAware`. So after a restart nothing runs and no file or key is read until the first
   unlock; then Android sends `BOOT_COMPLETED`. From then on the files and the Keystore keys for reading can also be
   used while the phone is locked, because these keys need neither a fingerprint nor an unlocked phone
   (`setUnlockedDeviceRequired` must not be set on them). The service has no way to the write codes.

### Stored data

9. Two files in the no-backup folder, replaced atomically, not encrypted: there is no text, name or address in them.

   `notify.json`, the settings:

   ```json
   { "version": 1, "on": true, "textOnLockScreen": false }
   ```

   `notified.json`, what was notified, per PC (the app's own PC id):

   ```json
   {
     "version": 1,
     "pcs": { "<PC id>": { "own": ["<message id>"], "summed": ["<message id>"], "keyRejected": false } }
   }
   ```

   `own` has a notification of its own, `summed` is part of the summary. An id stays until its question is known to be
   answered or deleted, so the file does not grow. Switching notifications off empties it.
10. A damaged `notify.json` means "off"; a damaged `notified.json` means "nothing notified yet". A later format has to
    read version 1, because an app update must not notify again.

### Rules for notifications

11. All rules are in `:core` and are computed from the state of the sync. A PC counts only while it is connected and
    completely loaded. In every other state nothing is posted, removed or forgotten for it. Outside that state only
    "key rejected" is notified, and a PC that was removed or is listed as "Same PC as" loses its notifications.
12. A notification is posted first and then stored. If the app ends in between, the same tag is posted again and
    replaces the first one without a sound.
13. Tags are built from internal ids only, because Android writes tags to its own log.
14. The intent behind a notification is immutable and names `MainActivity`; it holds the PC id and the message id. Any app
    can send such an intent, so the ids are only looked up in the stored messages. Unknown ids open the thread list.
15. The ongoing notification and "key rejected" contain names of PCs and are not shown on the lock screen
    (`VISIBILITY_SECRET`). While the phone is locked and the setting is off, a question and the summary (also its count)
    say only "A session asks you something"; at the unlock they are posted again without a sound.

## Consequences

- The process lives for days, not only while a screen is open. State that was cleared by closing the app now stays.
- The wake lock keeps the processor awake, also at night while the PCs are off. If the measured use is too high, option
  C for the hours without a reachable PC is the next step, in an issue of its own.
- After "Force stop", and after "Stop" in Android's list of active apps, nothing runs until the app is opened. The same
  holds after a restart while the owner has set the app's battery use to "Restricted".
- Without the battery exemption, Doze cuts the network and ignores the wake lock: questions arrive late.
- After a restart of the phone Android shows no old notifications, and the app does not repeat them. The question is
  still marked in the app.
- The drift check compares the manifest, the two file formats and rules 2, 7, 11 and 15 with the code.

## Sources

- [Service types](https://developer.android.com/develop/background-work/services/fgs/service-types),
  [time limits and boot](https://developer.android.com/about/versions/15/behavior-changes-15),
  [start from the background](https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start)
- [Doze](https://developer.android.com/training/monitoring-device-state/doze-standby),
  [keeping the phone awake](https://developer.android.com/develop/background-work/background-tasks/awake),
  [restricted battery use](https://developer.android.com/topic/performance/background-optimization)
- [Notification permission](https://developer.android.com/develop/ui/views/notifications/notification-permission),
  [Direct Boot](https://developer.android.com/privacy-and-security/direct-boot),
  [`BOOT_COMPLETED`](https://developer.android.com/reference/android/content/Intent#ACTION_BOOT_COMPLETED),
  [exported receivers](https://developer.android.com/guide/topics/manifest/receiver-element)
- Lock screen: Android's source, `NotificationLockscreenUserManagerImpl.needsRedaction` (the documentation does not
  mention the phone's own setting)
