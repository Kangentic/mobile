# Kangentic Privacy Policy

Last updated: 2026-12-30

Kangentic Mobile is a remote-control companion for agent sessions running in the desktop
Kangentic app. This policy explains what the app accesses and why.

## What the app accesses

- **Camera.** Used to scan the QR code the desktop app displays during pairing, and, when you
  choose Camera after tapping the paperclip, to take a photo you send to your agent. Pairing
  frames are processed on-device to read the code and are never stored or transmitted. A photo
  you take is handled as described under Photos and files.
- **Photos and files.** When you tap the paperclip and choose Photos or Files, your device's own
  picker opens and the app receives only the photos or files you pick; it never browses your
  photo library. Each one is sent only to your paired desktop, end-to-end encrypted over the same
  channel as everything else, so the relay cannot read it, and it is not sent to Kangentic or any
  third party. A photo from Photos or Camera is re-encoded before it is sent, which removes its
  location and other embedded (EXIF) data, except a GIF or WebP small enough to send as it is,
  which goes unchanged so an animation survives and keeps any data it carries; a file from Files
  is sent as it is (except a HEIC picture, which is converted the same way). While a file is being
  sent the app keeps a working copy in its own cache, and deletes it once the file is sent or you
  remove it; a copy left behind when the app closes is cleared by your device.
- **Microphone.** Used only when you tap dictation in the message composer, to turn speech into
  text via your device's built-in speech recognition. Audio is not stored or transmitted by
  Kangentic. Your device's speech engine may itself send audio to its own provider (for example
  Google or Apple) to produce the transcript; that processing is governed by your device
  provider's privacy policy, not this one.
- **Notifications.** The app registers for push notifications so the desktop can alert you to
  activity in your agent sessions. Push payloads are end-to-end encrypted ciphertext plus a
  generic placeholder; Kangentic's servers and any relay never see the plaintext content, and
  decryption happens only on your device.

## Crash reports

When the app crashes or hits an unexpected error, official builds send a crash report to
[Sentry](https://sentry.io), a third-party error-monitoring service, so the fault can be found
and fixed. This is diagnostics, not analytics: a report is sent only when the app breaks, and
nothing is sent to Sentry while it is working.

A crash report contains the technical details of the failure and the state the app itself was
in. It says which screen was open, by the fixed name the app gives that screen, and never which
task you had open or anything shown on it:

- the error type, message, and the stack trace showing where in the app's code it happened (when
  the app catches a failure and shows you an error instead of crashing, the message is replaced
  by a fixed label naming the part of the app that caught it; a message is kept when the app
  itself crashes, including when a screen fails to draw, because that text is written by the app
  rather than by anything you typed or received)
- the app version, plus the standard device diagnostics that accompany any crash report: your
  device model, its operating system version, and the ordinary technical state alongside them
  (things like battery level, free memory and storage, screen size and orientation, and device
  timezone)
- when the crash is caught by the operating system rather than by the app's own code, a short
  trail of technical state changes leading up to it: the app moving to the foreground or
  background, battery level and charging state, the screen turning on or off, and network
  conditions such as connection type, whether a VPN is active, signal strength, and approximate
  data throughput. On Android 17 and later it can also include the system's warning that the app
  was about to be judged not responding: what the app was slow to do, how long it had taken, and
  the system's own short description. These describe the app's and device's technical state, never
  yours
- a note that the system warned the app it was running low on memory, and how many such warnings
  there had been since the app started. It is a count and nothing more. The app records this
  itself because the system can shut it down for using too much memory without producing a crash
  report at all, and without the note there is no way to tell that apart from the app freezing or
  you closing it by hand. In practice this applies to iPhone and iPad: recent Android versions no
  longer send a low-memory notice of this kind, and the app deliberately does not count the
  notice they do send when you switch away, so this never records how often you moved between
  apps
- which screen was open when the app failed, and the screens you opened before it, in order. Each
  is a fixed name the app gives one of its screens, such as the task screen, with the view it was
  on (terminal, chat or changes). It is never which task, project or session the screen was
  showing, and nothing that was on it. The pairing screens are left out of the list of earlier
  screens, so a report does not record when you paired. Knowing where a failure happened, and
  how the app got there, is often the only way to reproduce it
- what the app's connection to your desktop was doing in the lead-up: connecting, connected, a
  secure session established, reconnecting, closed, and that the first board update of a session
  had arrived. Each is one fixed word, with the connection-attempt code described next beside it.
  No address, no project, and nothing your desktop sent
- a random code for the app's latest attempt to connect to the relay. The app makes a new one
  every time it connects or reconnects, and sends the same code to the relay with that attempt,
  so that a crash report can be matched to the relay's own record of that one connection when
  the relay is Kangentic's hosted one (the relay keeps those records for about a week). The
  code itself is made fresh for each attempt, is not derived from you, your device, your
  pairing or any earlier connection, and says nothing about what the connection carried. The
  match does connect the report, which can carry the crash-reporting ID described below, to
  what the relay recorded about that one connection: the IP address it came from and its timing
- an approximate location, at the level of a city and country, which Sentry works out from the
  IP address the report arrives from. The app never reads your location and has no location
  permission; this is Sentry's own lookup when the report reaches it. It is kept because where a
  failure happens can matter to fixing it, for example a network problem limited to one region

It deliberately does **not** contain your session content. No screenshots, no screen recording,
no on-screen text, no keystrokes, no console output, no network request details, no transcripts,
terminal output, code or diffs, no notification content, and no pairing or encryption keys. Those
are not stripped out afterwards; they are never collected in the first place.

There is no account to attach an identifier to, and the app sends no account, email, username, or
user profile with a crash report, and does not use crash data to build any picture of how you use
the app. A crash report does carry one identifier: a random ID generated on your device by the
crash-reporting software itself, not by Kangentic. It resets if you uninstall and reinstall the
app, it is not your device's hardware ID or an advertising ID, and it is not used to identify you
or to link a crash report to any other data. When the crash is caught by the operating system
rather than by the app's own code, that same random ID is additionally recorded as the report's
user field, which is why it is declared to both app stores. The connection-attempt code above is
not an identifier of this kind: it names one connection attempt, is replaced on the next one, and
is used only to find the relay's record of the connection a report was made during.

The screen names in a crash report are declared to both app stores as well, as information about
how the app is used. That is what a list of screens is, even when it is only ever sent inside a
report of the app failing, and we would rather declare it than argue it is something else.

Builds you compile yourself from the open-source repository have crash reporting switched off
entirely and send nothing.

## Usage analytics

Official builds send usage analytics to Kangentic's own server, which runs Umami, an open-source
analytics platform. They say which screens you open, that the app is newly installed (once, on its
first launch), and when you answer a prompt, send a message, send a photo or file, create
or move a task, pair with a desktop (and whether through our relay or your own), or open a
notification (and which kind of alert it was, such as input required), with the app version, your
phone's OS version and screen size, and your language. Never what you type, what your agents do,
or which task, project or desktop.

No cookies. Your IP address gives the country, region and city it points to, and is never stored.
A random analytics ID, made on your phone and not linked to your name, email or any account, is
sent with each event. After 13 months it is replaced, so older events cannot be traced to an
install. On Android a reinstall makes a new ID; an iPhone keeps it, as it keeps the app's other
settings.

You can turn this off in Settings, under Privacy. That stops usage analytics only; crash reports,
described above, are not affected. To have your data deleted, email the analytics ID shown there to
support@kangentic.com (please not a public GitHub issue, which would tie the ID to your account);
we delete every event carrying it within 30 days. Events older than 13 months no longer carry the
ID and cannot be found. We rely on our legitimate interest in improving the app. Builds you compile
yourself send nothing.

## What the app does not do

- **No account.** Pairing, transport, and notification code have no dependency on any Kangentic
  account or entitlement system. There is nothing to sign up for and no account data to collect.
- **No tracking.** Nothing is shared with advertisers or data brokers, and nothing links the
  app's data to you.
- **No sharing of your content with third parties.** The relay that carries traffic between your
  phone and desktop forwards encrypted ciphertext only, is self-hostable, and cannot read message
  content. Crash reports carry no session content either.
- **No data sale.**

## Connection and delivery metadata

Content is end-to-end encrypted, but carrying it still involves infrastructure that sees some
metadata. We would rather say so than imply otherwise.

- **The relay** sees source and destination IP addresses, connection timing, and frame sizes and
  frequency, and the random connection-attempt code described under Crash reports, which the app
  makes fresh for every attempt. It cannot read message content. You can avoid a
  Kangentic-operated relay entirely by self-hosting your own; a self-hosted relay's operator sees
  the code but never a crash report.
- **Push delivery** goes through Expo's push service and the platform push networks (Firebase
  Cloud Messaging on Android, APNs on iOS). Those services see your device's push token and
  delivery timing. They receive only the encrypted payload and the generic placeholder text, never
  the decrypted content.
- **Crash reporting** goes to Sentry, and only when the app actually fails. Sending a crash
  report necessarily reveals your device's IP address to Sentry, as any network request does,
  and Sentry uses it to attach the approximate city-level location described above.
- **Usage analytics** go to Kangentic's analytics server at analytics.kangentic.com, in Ashburn,
  Virginia, in the United States, behind Cloudflare. Our hosting provider and Cloudflare process
  them as our processors, and we share them with no one else. The server sees your IP address, as any
  request reveals it, and keeps only the country, region and city it points to.

## Data storage

Pairing keys and trust anchors are stored using your device's secure hardware-backed storage
(Keychain on iOS, Android Keystore on Android). Session content lives only in memory on your
device while the app is running: it is never written to a Kangentic-operated server, nor to any
third-party service. A photo or file you choose to send is stored by your own paired desktop, in
your project's folder, and nowhere else. Apart from that, the only data that leaves your device
and is stored elsewhere is a crash report, which is retained by Sentry for 30 days, and usage
analytics, which are stored on Kangentic's analytics server described above, with nightly
backups in Falkenstein, Germany, deleted after 28 days. Neither contains session content.

## Changes to this policy

If this policy changes, the update date above will change and the revised policy will be
published at the same URL.

## Contact

Questions about this policy can be raised via the project's GitHub repository.
