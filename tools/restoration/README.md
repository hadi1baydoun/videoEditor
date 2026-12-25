# Local learned restoration (optional)

Video output → Enhancement → Method → **Learned restoration** uses Real-ESRGAN locally. It runs on this PC's graphics through Vulkan. It uses no network and no AI service. The binaries are not committed; place them here.

| File | Source | SHA-256 (installed 2026-10-01) |
|---|---|---|
| `realesrgan-ncnn-vulkan.exe` (+ `vcomp140.dll`) | [Real-ESRGAN v0.2.5.0, realesrgan-ncnn-vulkan-20220424-windows.zip](https://github.com/xinntao/Real-ESRGAN/releases/tag/v0.2.5.0) (zip sha256 `abc02804e17982a3be33675e4d471e91ea374e65b70167abc09e31acb412802d`) | `07e49f7cbb4ede01ae4dd4c399d3a7e5846e3d2085c3128eff881e55cb7b1a0c` |
| `models/realesr-animevideov3-x2.bin` / `.param` (used) | same archive | `548a36f9c3f4ab8da56cd3b13badf23968bee207b396dad14d04b830e5f2ab2d` |
| other `models/*` | same archive (not used by default) | — |

License: BSD-3-Clause (Real-ESRGAN, ncnn). The app records the executable and model hashes in every result it produces.

Restoration is used only if it reproduces your recording when scaled back down. The check runs per recording on 3 sample frames, using text-block similarity: worst ≥ 0.90, mean ≥ 0.97, with no color shift. If restoration fails the check, the conservative finishing path is used. The reason is recorded and shown.

On the 2026-10-01 tutorial footage, both bundled models changed letters in small table text: "BOTTOM" became "BOTTON", and "TRADE" was distorted. Their worst-block similarity was 0.83 and 0.78, so the check refuses them. This means screen recordings normally stay on the finishing path. Missing information cannot be guaranteed recoverable.
