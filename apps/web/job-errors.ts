/** Public recovery guidance for durable jobs; never reflect raw child output. */
const guidance:Record<string,string>={
 DISK_RESERVE_REQUIRED:'Processing paused because available disk space fell below the reserve. Free space or review the reserve in Settings, then resume this job.',
 MEMORY_RESERVE_REQUIRED:'Processing paused because available memory fell below the reserve. Reduce other memory use, then resume this job.',
 MAINTENANCE_ACTIVE:'This job is waiting for local backup or maintenance to finish. Resume it when maintenance is complete.',
 UNSAFE_PATH:'The app could not verify that a file stays inside its managed data folder. Check the data location in Diagnostics before resuming.',
 SOURCE_HASH_MISMATCH:'The source no longer matches its imported fingerprint. Import the changed recording as a new source; existing versions still refer to the original bytes.',
 DECODE_FAILED:'The media could not be decoded. Check that the source is complete and playable, then import a corrected copy if necessary.',
 NATIVE_AUTHORITY_REQUIRED:'The native Director has no current isolation and vision proof. Open Settings to review its precise blocker.',
 STALE_APPROVAL:'This version or its inputs changed after approval. Review and approve the current version before continuing.',
 INSUFFICIENT_CREDITS:'The exact speech request exceeds the authorized allowance. Review its reservation and allowance in Voice & music.',
 NARRATION_DOES_NOT_FIT:'The measured speech is longer than its approved slot. Review a timing adjustment in Voice & music; do not generate the same speech again.',
 RETRY_LIMIT:'This job reached its bounded attempt limit. Review Diagnostics and correct the cause before requesting new work.',
 CANCELLED:'This job was cancelled. Completed immutable assets are preserved.',
 JOB_FAILED:'Processing stopped unexpectedly. Review Diagnostics before resuming; any uncertain paid request must be reconciled in Voice & music.',
};
export function jobFailureMessage(code:unknown){return (typeof code==='string'?guidance[code]:undefined)??'This job stopped without completing. Review its diagnostic code and the relevant production stage before resuming. Completed versions remain preserved.';}
