import {spawn} from 'node:child_process';

/**
 * Windows' built-in OCR (Windows.Media.Ocr) through a small PowerShell WinRT helper — local only, no install, no network
 *. Optional: when Windows OCR is not available, `ocrAvailable()` is false and the callers fall
 * back to their pixel checks (numberLine) — never to an assumed success.
 */
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + '`' + String.raw`1' })[0]
function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $null = $t.Wait(-1); $t.Result }
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { '{"available":false,"results":[]}'; exit 0 }
$out = @()
foreach ($p in ($env:AVF_OCR_PATHS -split '\|')) {
  if (-not $p) { continue }
  try {
    $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($p)) ([Windows.Storage.StorageFile])
    $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $lines = @($result.Lines | ForEach-Object { $_.Text })
    $stream.Dispose()
    $out += [pscustomobject]@{ path = $p; lines = $lines }
  } catch { $out += [pscustomobject]@{ path = $p; lines = @(); error = $_.Exception.Message } }
}
[pscustomobject]@{ available = $true; results = $out } | ConvertTo-Json -Depth 4 -Compress
`;
let availability: Promise<boolean> | null = null;
type Raw = {available: boolean; results: Array<{path: string; lines: string[] | string | null; error?: string}> | {path: string; lines: string[] | string | null; error?: string}};
function runOcr(paths: string[], timeoutMs: number): Promise<Raw | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise(done => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT], {windowsHide: true, env: {...process.env, AVF_OCR_PATHS: paths.join('|')}});
    let out = ''; const timer = setTimeout(() => {child.kill(); done(null);}, timeoutMs);
    child.stdout.on('data', c => {out += c.toString();}); child.on('error', () => {clearTimeout(timer); done(null);});
    // A character outside the console code page (e.g. "·") reaches stdout as a raw control byte, which is invalid
    // inside a JSON string — every read of such a screen failed silently. Control bytes become spaces before parsing.
    child.on('close', () => {clearTimeout(timer); try {done(JSON.parse((out.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? 'null').replace(/[\u0000-\u001f]/g, ' ')) as Raw);} catch {done(null);}});
  });
}
/** Whether Windows OCR works on this PC (checked once). */
export function ocrAvailable(): Promise<boolean> {
  availability ??= runOcr([], 45_000).then(r => !!r?.available).catch(() => false);
  return availability;
}
/** The text lines Windows OCR reads in each image (PNG / JPG paths); null when OCR is not available. */
export async function readText(paths: string[], timeoutMs = 60_000): Promise<Map<string, string[]> | null> {
  if (!paths.length || !(await ocrAvailable())) return null;
  const r = await runOcr(paths, timeoutMs); if (!r?.available) return null;
  const list = Array.isArray(r.results) ? r.results : [r.results], out = new Map<string, string[]>();
  for (const x of list) out.set(x.path, Array.isArray(x.lines) ? x.lines : x.lines ? [x.lines] : []);
  return out;
}
/** Digits of a value ("$1,625.95" → "162595"), for comparing what OCR read with what the plan shows. */
export const digitsOf = (v: string) => v.replace(/[^\d]/g, '');
/** The numeric value of a written number ("+108.10 %" → 108.1, "$12,650.17" → 12650.17; null without digits). */
export const numberOf = (v: string) => {const m = /\d[\d,]*(?:\.\d+)?/.exec(v); if (!m) return null; const n = Number(m[0].replace(/,/g, '')); return Number.isFinite(n) ? n : null;};
/** The same number however it is written — "+108.1 %" = "108.1%" = "+108.10%" (sign, spaces, trailing zeros; a % only against a % or a bare value). */
export const sameNumber = (a: string, b: string) => {const x = numberOf(a), y = numberOf(b); if (x == null || y == null) return false; const pa = /%/.test(a), pb = /%/.test(b);
  if (pa !== pb && /[$€£¥]/.test(pa ? b : a)) return false; return Math.abs(x - y) <= Math.max(0.0005, Math.max(x, y) * 0.0002);};
/** True when OCR found any readable word or number (≥ 2 letters or digits in a row) — used to refuse fills and AI clips with text. */
export const hasGlyphs = (lines: string[] | undefined) => (lines ?? []).some(l => /[\p{L}\p{N}]{2,}/u.test(l));
/**
 * OCR text holds a value's digits, allowing the usual confusion of a styled (slashed / dotted) zero read as 8
 * ("+$5, 486" holds "+$5,406"). Spaces and separators are ignored.
 */
export const holdsDigits = (text: string, value: string) => {const k = (s: string) => digitsOf(s).replace(/0/g, '8'), want = k(value); return want.length >= 2 && k(text).includes(want);};
