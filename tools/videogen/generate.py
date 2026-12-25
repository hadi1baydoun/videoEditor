"""Local text-to-video for Algonney Video Factory (OpenVINO GenAI + LTX-Video 2B, on this PC's Intel GPU, else its CPU).

Called by apps/server/videogen.ts with one JSON argument:
  {"model": dir, "prompt": str, "negative": str, "width": int, "height": int, "frames": int, "fps": int,
   "steps": int, "guidance": float, "seed": int, "out": dir, "device": "GPU" | "CPU"}
Prints one JSON object per line: {"device": ...} once, {"step": i, "total": n} per denoising step, then
{"done": true, "frames": n} — or {"error": "..."} and exit code 1. Frames are written as PNG files f00000.png, ...
"""
import json
import os
import sys


def say(obj):
    print(json.dumps(obj), flush=True)


def main():
    args = json.loads(sys.argv[1])
    import numpy as np
    import openvino_genai as ov_genai
    from PIL import Image

    pipe, device = None, None
    for dev in ([args.get("device", "GPU"), "CPU"] if args.get("device", "GPU") != "CPU" else ["CPU"]):
        try:
            pipe, device = ov_genai.Text2VideoPipeline(args["model"], dev), dev
            break
        except Exception as error:  # the GPU may not take the model: the CPU is tried next
            say({"note": f"{dev} could not load the model: {str(error)[:200]}"})
    if pipe is None:
        raise RuntimeError("The model could not be loaded on the GPU or the CPU.")
    say({"device": device})

    def progress(step, total, _latent):
        say({"step": int(step) + 1, "total": int(total)})
        return False

    result = pipe.generate(
        args["prompt"],
        negative_prompt=args["negative"],
        width=args["width"],
        height=args["height"],
        num_frames=args["frames"],
        frame_rate=args["fps"],
        num_inference_steps=args["steps"],
        guidance_scale=args["guidance"],
        generator=ov_genai.TorchGenerator(args["seed"]),
        callback=progress,
    )
    video = getattr(result, "video", result)
    data = np.array(getattr(video, "data", video))
    if data.ndim == 5:
        data = data[0]
    if data.ndim != 4:
        raise RuntimeError(f"Unexpected video shape {data.shape}")
    if data.shape[-1] not in (3, 4) and data.shape[1] in (3, 4):
        data = np.transpose(data, (0, 2, 3, 1))
    if data.dtype != np.uint8:
        data = np.clip(data * 255.0 if float(data.max()) <= 1.0 else data, 0, 255).astype(np.uint8)
    os.makedirs(args["out"], exist_ok=True)
    for i, frame in enumerate(data):
        Image.fromarray(frame[..., :3]).save(os.path.join(args["out"], f"f{i:05d}.png"))
    say({"done": True, "frames": int(len(data))})


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        say({"error": str(error)[:600]})
        sys.exit(1)
