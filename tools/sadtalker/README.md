# Local presenter (optional, advanced)

[SadTalker](https://github.com/OpenTalker/SadTalker) (Apache-2.0) makes a photo speak the narration, on your own PC. It is slow on a normal processor (minutes for each second of video) and there is no automatic installer yet. The app works fully without it, and shows the option only when these files are in this folder:

1. `source/`: run `python tools/sadtalker/fetch_source.py`. It downloads the pinned SadTalker source and checks every file.
2. `models/`: `SadTalker_V0.0.2_512.safetensors` and `mapping_00109-model.pth.tar` from the [SadTalker v0.0.2-rc release](https://github.com/OpenTalker/SadTalker/releases/tag/v0.0.2-rc).
3. `support_weights/`: `alignment_WFLW_4HG.pth` and `detection_Resnet50_Final.pth` from the [facexlib v0.1.0 release](https://github.com/xinntao/facexlib/releases/tag/v0.1.0).
4. `venv/`: a Python environment with PyTorch and the packages of SadTalker's own `requirements.txt`.

Use only your own photo, or one you have clear permission to animate, and label the result as AI-made.
