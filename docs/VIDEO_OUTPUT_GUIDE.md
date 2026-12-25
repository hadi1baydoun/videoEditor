# Video output: features and owner workflow

## What changed

Video output now provides a single workspace for choosing output settings, creating separate versions of an existing edit, reviewing those files, approving one exact version, and preparing files for selected social platforms.

The original video stays accessible. Creating another version does not rerun the Director, generate new narration, or replace the creative edit. The rendering, frame-rate conversion and enhancement stages run locally without LLM tokens or paid external processing.

Initial creative production can still use the configured Director and speech providers. The zero-token statement applies to the local output/version/enhancement pipeline, not to every operation in the application.

## Settings

| Control | Available choices | Behavior |
|---|---|---|
| Resolution | 720p, 1080p, 1440p, 4K, Custom | Chooses actual final output dimensions. Landscape presets include 1280 x 720, 1920 x 1080, 2560 x 1440 and 3840 x 2160. |
| Shape | Landscape 16:9, Vertical 9:16, Square 1:1, Portrait 4:5 | Uses the corresponding output geometry. Actual dimensions appear in the summary. |
| Custom size | Even whole-number width and height | Current bounds are 240-3840 pixels per side and at most 3840 x 2160 pixels in total. Some preset/shape combinations exceed these bounds and cannot be processed. |
| Frame rate | 24, 25, 30, 50, 60 fps | The edit is composed at 30 fps. Other rates convert the finished render: frames are dropped or repeated, without generated motion interpolation. |
| Preview | Fast, Same as final | Fast caps the review preview at 1080 lines. The semantic review composition remains 16:9; final shape and dimensions are handled by delivery. |
| Enhancement | Off, Gentle, Strong | Selects local finishing applied when explicitly creating a new output version. |
| Mild denoise | On/off | Controls the local temporal/spatial denoise filter. |
| Sharpen | Adjustable, 0-1.5 | Controls sharpening strength. Gentle defaults to 0.45; Strong to 0.90. |

Settings save automatically after a short delay and are stored per project. Saving alone starts no full-video processing. The Create button is unavailable while settings are being saved or have an error.

## How to use it

1. Produce the initial edit and watch it in step 4, **Review the edit**. Request creative changes there if needed.
2. Choose the desired resolution, shape, frame rate and enhancement in **Video output**.
3. Wait for the saved indicator, then press **Create new video version**.
4. Watch the new version when its processing stages finish. The Original and earlier versions remain listed and downloadable.
5. Press **Approve this version** beside the exact file you want to use.
6. Choose the destinations, including the approved file itself and/or the existing platform profiles.
7. Confirm that you watched and listened to that exact version, then press **Approve and prepare files**.
8. Review platform files that use a new size or layout before downloading them for manual upload.

Final approval now lives in Video output. Reviewing an initial preview or selecting destinations does not silently grant approval. Local permission to make a review version is separate from final owner approval.

## Separate versions and processing

Each request creates a persistent output-version record before work is queued. Its snapshot contains the edit identity, selected dimensions, frame rate, enhancement parameters, rendering permission and creation time. Changes to settings affect subsequent requests, not work already running.

The worker processes the stages in order:

1. **Rendering:** compose the existing edit from its source media at the selected dimensions, preserving the timeline, existing audio, captions, privacy masks and cleanup treatment.
2. **Frame rate:** convert that exact rendered artifact when the chosen rate is not 30 fps.
3. **Enhancing:** finish that exact resulting file if enhancement is selected.

Original media, the first preview and completed earlier versions are preserved. The new final file has its own asset ID and hash. Existing identical verified artifacts may be reused; a new output request does not imply a new creative story or new detail in the source.

The interface shows real stage states and the scanning animation during active work. FFmpeg percentages are measured from processing progress; stages without percentage reporting use an indeterminate indicator. The delivery-render call currently does not forward its available percentage callback, so a long unchanged Rendering message alone does not establish a stall.

Jobs persist across refreshes. Cancel and Retry are provided; retries can reuse intact completed stages. Active-work controls prevent duplicate requests. Reduced-motion styling stops the decorative scan animation.

## PC resources

The assessment reads CPU information, total/free RAM, available disk space in the managed data location, installed FFmpeg capabilities and local browser availability. Detected graphics hardware is shown, with an explicit explanation that this implementation uses CPU encoding and software rendering.

Results distinguish estimated feasible work, demanding work and blocked work. Memory/disk figures are estimates, not a measured maximum resolution for the machine. Stages are assessed separately, and resources are checked again before processing. The disk checks retain a reserve; selected resolution and enhancement are not silently reduced.

Optional local calibration times a short enhancement pass and records available peak process-memory measurements. A time projection is used only when its dimensions and enhancement parameters match. It does not predict Chrome/Remotion rendering time. More pixels, a higher frame rate and stronger filtering can require more time or disk space; the application does not claim an exact universal multiplier.

## Social-platform outputs and approval

Existing profiles include YouTube landscape and Shorts, TikTok portrait, Instagram Reel, Facebook Reel/feed, X feed and an optional square format. They are house output profiles, not proof of account eligibility or universal current platform limits.

Approval records identify the exact original or new output file and its hash. A platform set retains that approved source and its treatment.

- Matching dimensions can reuse the exact approved file.
- Different dimensions/layouts render the same edit at the platform profile size, then apply the selected frame rate and enhancement treatment.
- New layouts require their own viewing confirmation. Failures retain successful files, and retry handles unfinished work.
- Selecting platforms prepares local files. It does not publish, log in to social accounts, or authorize automatic uploads.

The existing separate package/release, licensing, rights and metadata gates remain relevant. A downloadable local artifact is not a claim that all release requirements or platform-upload limits have passed.
