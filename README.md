<div align="center">

<img src="apps/web/public/icon-192.png" alt="Algonney Video Factory logo" width="96" />

# Algonney Video Factory

**Turn screen recordings, photos, or just an idea into a finished video, by chatting with an AI director on your own PC.**

![Windows 10 and 11](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?style=flat-square)
![Node.js 24](https://img.shields.io/badge/Node.js-24-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Rendered with Remotion](https://img.shields.io/badge/Rendered%20with-Remotion-0B84F3?style=flat-square)
[![MIT licence](https://img.shields.io/badge/Licence-MIT-22c55e?style=flat-square)](LICENSE)

[**Quick start**](#-quick-start) · [**What it does**](#-what-it-does) · [**Connect your AI**](#-connect-your-ai) · [**Help**](#-help)

<br />

<img src="docs/images/editor.png" alt="The editor: your media on the left, the video in the middle, the AI director on the right, the timeline below" width="100%" />

</div>

---

You drop in a recording and write *"make a one-minute tutorial with a voice"*. The app looks at your video, plans the edit, writes and speaks the narration, adds zooms, highlights, captions and music, and shows you the result on a real timeline. You ask for changes in plain words, then export.

Your recordings, projects and finished videos stay on your computer. Rendering is local, with no watermark and no upload.

## ✨ What it does

| | |
|---|---|
| 🎬 **Tutorials from recordings** | Cuts waiting time, zooms to the right button, adds step labels, captions and a closing screen |
| 🖼️ **Films from photos** | Trailers, product videos and promos made from screenshots and pictures, with a moving camera |
| 💡 **Films from nothing** | No media? Describe the idea and it draws the screens, text and motion graphics |
| 💬 **Edit by chatting** | "Slower zooms", "fix the ending", "replace the music", "make a 15-second vertical cut" |
| 🎚️ **A real editor** | Timeline, text designs, effects, music library and undo, when you want to do it by hand |
| 🎙️ **Free offline voice** | Narration on your own PC with no key and no daily limit |
| 🎵 **Music you can use** | Finds free licensed tracks and keeps the source and credit of each one |
| 📐 **Every format** | 16:9, 9:16, 1:1 and 4:5, up to 4K |

## 🚀 Quick start

**You need** 64-bit Windows 10 or 11, [Git](https://git-scm.com/download/win), [Node.js 24](https://nodejs.org) (24.11.1 or newer), Google Chrome or Microsoft Edge, and about 3 GB of free space.

**1. Get it and set it up** (in PowerShell or Command Prompt)

```powershell
git clone https://github.com/hadi1baydoun/videoEditor.git
cd videoEditor
.\setup.cmd --voice --sounds
```

Setup installs the packages, downloads FFmpeg, builds the app, and adds the free voice and a starter set of music and sounds. The downloads can take several minutes. It needs no administrator rights, and if something stops you can run it again: it continues where it was.

The voice also needs [Python 3.10 to 3.13](https://www.python.org/downloads/). For the smallest install, run `.\setup.cmd` alone and add the extras later.

**2. Start it**

```powershell
.\start.cmd
```

The app opens at **http://127.0.0.1:4317**. You can also double-click `start.cmd`. To close it, use `stop.cmd`.

**3. Make your first video**

1. Go to **Settings > AI & Models** and connect your AI ([see below](#-connect-your-ai)).
2. Create a project and drop in a recording or some pictures. For a recording, press **Confirm your recordings** and tick that it is yours to edit.
3. Tell the chat what you want.
4. Watch the draft, ask for changes, and press **Export**.

Finished videos are also copied to the `videosedited` folder on your Desktop.

## 🤖 Connect your AI

The *Director* is the AI that plans your video. Use your own account, one is enough:

| Director | What you need | Cost |
|---|---|---|
| **Codex** | A ChatGPT plan and the Codex CLI: `npm i -g @openai/codex` | Included in your plan's limits |
| **GLM** | A Z.AI Coding Plan and [OpenCode](https://opencode.ai) | Included in your plan's limits |
| **Claude** | An Anthropic API key and [OpenCode](https://opencode.ai) | Pay per use |

You can use the editor, import media and export without any AI. The chat and automatic editing need a Director.

<details>
<summary><b>Optional paid services for AI images, video, presenters and voices</b></summary>

<br />

Add a key in **Settings > AI & Models** only if you want one of these. Before anything paid runs, the app shows a cost card and waits for your approval. You can also set a monthly and a per-film budget.

- **Video:** Kling, Runway, Luma, Google Veo, MiniMax Hailuo, Seedance, fal.ai, Replicate, OpenRouter
- **Images:** FLUX, GPT Image, Seedream
- **Presenter:** HeyGen
- **Voices:** ElevenLabs, OpenRouter
- **Free stock clips:** Pexels, Pixabay

The prices on the card come from `config/ai-prices` and may be out of date. The provider's own bill is the real cost.

</details>

<details>
<summary><b>Optional tools that run on your own PC</b></summary>

<br />

- **AI video clips** (LTX-Video): install from inside the app. It downloads several GB, so read the model's licence first.
- **Upscaling** (Real-ESRGAN): see [tools/restoration](tools/restoration/README.md).
- **Talking presenter from a photo** (SadTalker): manual setup for advanced users, see [tools/sadtalker](tools/sadtalker/README.md).
- **Click recorder**: a Chrome and Edge extension that records where you click, see [apps/recorder-extension](apps/recorder-extension/README.md).

</details>

## 🧭 How it works

```mermaid
flowchart LR
  A["🎥 Your media<br/>or an idea"] --> B["👀 The app<br/>studies it"]
  B --> C["🧠 AI Director<br/>writes a plan"]
  C --> D["✅ Every step<br/>is checked"]
  D --> E["🎞️ Rendered<br/>on your PC"]
  E --> F["💬 You ask<br/>for changes"]
  F --> C
  E --> G["📦 Export"]
```

The AI never touches your files. It returns a plan, the app checks it, and ordinary code makes the video. More in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## 🔒 Privacy

- The app is reachable only from your own computer.
- Your full recordings are not uploaded to the Director. It receives your request, selected frames and pictures, and text about the project, through the AI account you connected.
- A paid service receives only what its job needs, such as a prompt, a reference picture or the narration text.
- Keys added in **AI & Models** for images, video, presenters and voices are encrypted with your Windows account. Two are stored as plain text in your own files: a Director key (GLM or Claude) goes to OpenCode's sign-in file, and an OpenRouter key saved in the narration settings goes to the `.env` file in this folder. Git ignores `.env`; never share either file.
- Projects are in `%LOCALAPPDATA%\AlgonneyVideoFactory`, outside this folder, so updating the code does not touch them.

## 🆘 Help

<details>
<summary><b>Setup says Node.js 24 is needed</b></summary>

Run `winget install OpenJS.NodeJS.LTS`, open a new terminal and check with `node --version`. The app needs version 24, not a newer or older major version.
</details>

<details>
<summary><b>Port 4317 is already in use</b></summary>

```powershell
$env:AVF_PORT = '4400'
.\start.cmd
```
</details>

<details>
<summary><b>The voice could not be installed</b></summary>

It needs Python 3.10 to 3.13. Run `winget install Python.Python.3.12`, open a new terminal, then run `node scripts/setup.mjs --only-extras --voice`.
</details>

<details>
<summary><b>How do I update?</b></summary>

```powershell
.\stop.cmd
git pull
.\setup.cmd
.\start.cmd
```
</details>

<details>
<summary><b>Does it work on Mac or Linux?</b></summary>

Not yet. Key storage, text reading and the start scripts use Windows features.
</details>

Something else? [Open an issue](https://github.com/hadi1baydoun/videoEditor/issues) and include the message you saw. Remove keys and private pictures first.

## 🛠️ For developers

```powershell
npm run dev        # run from source, with a log
npm run typecheck  # quick check
npm run build      # build the app
npm test           # full test run (a few tests need local media and are skipped without it)
```

Using Claude Code, Codex or another coding agent? It will read [AGENTS.md](AGENTS.md), so you can clone the project and ask it to set the app up or change it for you. Pull requests are welcome.

## 📄 Licence

The code is [MIT](LICENSE). Some parts it uses have their own terms:

- **Remotion**, which renders the videos, is free for individuals, non-profits and companies of up to 3 people. Larger companies need a [Remotion licence](https://www.remotion.dev/docs/license).
- **FFmpeg, fonts, AI models, music and sounds** keep their own licences. Setup downloads them from their publishers. When a music track asks for credit, the app shows you the text to include.
- "Algonney" and its logo are the project's name and mark. Please use your own if you publish a changed version.

<div align="center">
<br />
<sub>If this helps you make something, a ⭐ helps other people find it.</sub>
</div>
