# FFmpeg

`setup.cmd` downloads FFmpeg 9.0.2 (the Gyan "essentials" build linked from [ffmpeg.org](https://ffmpeg.org/download.html)) into this folder. The archive is checked against its pinned SHA-256 before it is unpacked. Interrupted downloads continue when you run setup again.

`paths.json` (made by setup) tells the app where the two programs are and which filters they have. Nothing here is committed to Git, and nothing is added to your PATH.

FFmpeg is a separate program with its own licence (this build includes GPL parts). The app starts it as an external process and does not redistribute it.
