# Local delivery

`DeliveryService(store, approvals?)` owns migration 12 and the delivery tables.
`registerDelivery` in `apps/server/delivery.ts` registers profile, preview,
package, licensing and exact release-review routes. The durable worker calls
`executeDeliveryJob(store,job,signal,onStage)` for `DELIVERY_PREVIEW` and
`DELIVERY_EXPORT`. `DeliveryWorkspace` exposes reviewed context/detail layouts,
technical subject approval and owner licensing/release setup.

| API | Meaning |
| --- | --- |
| `previewBatch(projectId,{versionId,profileIds,layout},signal,onStage)` | Original-source derivatives, preserving the approved story and duration. |
| `exportPackage(projectId,{versionId,subjects},signal)` | Recheck exact gates and atomically publish a local package. |
| `release.eligibility(projectId,request)` | Async QA byte verification, trust, current rights, production and license preflight. |
| `release.approve(projectId,{...request,eligibilityHash,confirmed:true,action:'APPROVE_EXACT_LOCAL_PACKAGE'})` | Explicit owner approval of the exact eligible package inputs. |
| `resolveExport(projectId,exportId)` | Verify historical approvals, manifest and file hashes for learning/publication binding. |
| `listExports(projectId)` | Durable existing export identities. |

Previews require current exact content approval. Their controller resolves
`getRenderPlaybackMaps`, `getVersionBrand`, `getVersionCompileContext` and
`getApprovedProduction`; source-map and brand hashes must match the approved
master. Original source proxies retain verified native provenance. Approved
master audio is retained without altering timing. No compressed-master crop
substitutes for rendering the source composition. Semantic shorts require
their own separately approved story/version.

FIT_CONTEXT preserves the complete composition. CONTEXT_DETAIL adds a separate
detail view with complete source-hash-bound keyframes; the full context remains
visible. These are explicit reviewed region paths, not automatic tracking.
`derivedFrameToSources` retains master output frames and all source references.
Native encode/probe/full-decode/hash checks precede technical review. Identical
encode settings share bytes; per-profile failures remain visible and successful
previews survive cancellation/retry.

Profiles distinguish editable house settings (including four safe margins) from dated official guidance.
They remain UNVERIFIED_PROFILE, account NOT_CHECKED and uploadReady false.
Unknown account maxima are never guessed. Technical review must inspect actual
portrait readability, not infer it from preserved geometry.

`POST /api/delivery/profiles/:profileId/checks` records a local user's explicit
public-source review with the expected current profile hash, an official URL,
actual check date, next-review date, evidence scope and nullable numeric limits.
Only `PUBLIC_LIMIT` records may set numerical platform constraints. Unavailable
or conflicting guidance remains explicit. This makes no network request or
account-verification claim. Rechecking an exact URL replaces that source in a
new immutable profile snapshot; history stays in `delivery_profiles`. A changed
profile requires a new reviewed preview for future packages, while saved exports
retain their historical profile. The current renderer supports H.264/AAC at 30
fps; unsupported codec choices are not presented as working controls.

Every export awaits `QaService.requireReady` at eligibility and immediately
before package publication. QA report/review IDs and hashes bind the manifest;
TEST fixtures require explicit TEST review. Native semantic-provider QA remains
UNVERIFIED unless separately proved. Real export additionally requires current
source/privacy/factual/voice/music rights, exact content/formats/production,
an unrevoked owner licensing record and exact owner local-release approval.
The UI records licensing basis, safe official evidence URLs and explicit owner
confirmation; it does not infer entitlements or buy anything. The inventory is
pinned to Remotion 4.0.529; a version change requires renewed license review.

The package contains deduplicated media, thumbnails, metadata, UTF-8 SRT/VTT
with precise version offsets, approved music credits, QA and hash manifests.
Each advertised translated language must cover every exact English output
segment, including repeated placements. Missing translations, duplicate groups,
changed audio identities or timing fail before a package is published. Partial
language files are never labelled complete. Final derived audio uses exact
approved AAC packets and decoded samples; current release binds the measured
preview proof, packaging rechecks unique output files, and per-profile evidence
hashes are retained in the manifest and QA report.
Private staging is atomically renamed under exports. No source path, token,
credential, separate music download or font file is exported. Historical
packages remain immutable and verifiable after newer versions. Status is
LOCAL_FIXTURE_PACKAGE_READY or LOCAL_OWNER_PACKAGE_READY, never permission to
post. There is no network upload route. Owner active time remains unmeasured.

## Verification state

`delivery_export_attempts` journals the exact immutable record/manifest hashes
before atomic rename. Await `new DeliveryService(store).reconcileExports()`
once before workers start. It verifies full published files and historical
approvals before recovering a missing database commit. Unrenamed staging is
aborted, corrupt packages need review, and no recovery path deletes files or
treats the existence of a directory as success. The UI exposes those states.

Completed packages record music use through `packages/music/export-history.ts`.
The sealed manifest contains opaque track/source/rights identities and the
rights-snapshot hash, without private licensing evidence text. The SQLite
transaction that registers a successfully renamed package also inserts its
music-use rows; invalid rights roll back both records. The history key is the
package manifest hash, track and exact version. Repeated completion/resolution
is idempotent. Startup reconciliation verifies preserved packages before
backfilling missing history, including old packages whose sealed attribution
contains the original rights ID. Archived rights that were valid at completion
remain usable as historical evidence after current expiry/revocation; they grant
no permission for a new export. Project backups retain related `music_history`
and `music_export_uses` records. TEST actors stay explicitly labelled.
# Reviewed publishing metadata

`MetadataStore` persists immutable title/description/chapter drafts and separate explicit TEST/OWNER reviews, bound to the version plan hash and rendered preview bytes. The mounted editor offers a deterministic local starting suggestion: the exact plan title, complete measured narration text or visible title text, and chapter markers from compiled output times. With neither narration nor visible titles, it uses only the plan title and generic numbered scene markers. It does not infer scene contents or invent claims. A transcript exceeding the description limit is left for explicit editing rather than silently truncated. Existing saved drafts are never replaced without a user action. All suggestions still require an immutable save and separate explicit review. Chapter times are ordered master-output microseconds, beginning at zero when used and ending before the preview duration. A metadata edit requires a fresh review and changes package eligibility even if the video bytes stay the same.

Package jobs capture the current eligibility hash when queued. Packaging binds metadata/review hashes into the request identity, release eligibility, manifest and `metadata/content.json`; it rechecks current inputs before committing. Historical exports resolve their original immutable metadata/review IDs, preserving old accepted copy after newer drafts or versions. Metadata review does not publish or grant visual/content, rights, commercial-license or spend approval.

Endpoints mounted by `registerDelivery`: `GET/POST /api/projects/:id/versions/:versionId/metadata` and `POST .../metadata/review`. The editor supports Arabic/English text and chapter rows, shows saved history and reports stale writes. Focused contracts are in `tests/metadata.test.ts`; actual package assertions are in `tests/delivery.test.ts`.
