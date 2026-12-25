"""SadTalker launcher for Algonney Video Factory (apps/server/talking-head.ts).

Runs the unmodified SadTalker source (./source, revision in source_revision.txt) with the weights in ./models on the CPU.
Compatibility shims are applied here instead of editing installed packages:
- torchvision >= 0.17 removed torchvision.transforms.functional_tensor, which basicsr (via gfpgan) still imports.
- NumPy >= 1.24 removed np.float / np.int / … which SadTalker's face code still uses.
Usage: talk.py --image face.png --audio voice.wav --out result.mp4 [--still] [--preprocess full|crop] [--pose 0..45]
       [--expression 1.0] [--size 256|512]. Prints one JSON line at the end.
"""
import argparse, glob, json, os, runpy, shutil, sys, tempfile, time, types

HERE = os.path.dirname(os.path.abspath(__file__))
SOURCE = os.path.join(HERE, 'source')


def shim():
    # NumPy >= 1.24 removed the old scalar aliases SadTalker's face code still uses (np.float in my_awing_arch.py, …).
    import numpy as np
    for name, kind in (('float', float), ('int', int), ('bool', bool), ('complex', complex), ('object', object), ('str', str)):
        if name not in np.__dict__:
            setattr(np, name, kind)
    import torchvision.transforms.functional as F
    if 'torchvision.transforms.functional_tensor' not in sys.modules:
        mod = types.ModuleType('torchvision.transforms.functional_tensor')
        mod.rgb_to_grayscale = F.rgb_to_grayscale
        sys.modules['torchvision.transforms.functional_tensor'] = mod


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--image', required=True)
    ap.add_argument('--audio', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--preprocess', default='full', choices=['full', 'extfull', 'crop', 'extcrop', 'resize'])
    ap.add_argument('--still', action='store_true')
    ap.add_argument('--pose', type=int, default=0)
    ap.add_argument('--expression', type=float, default=1.0)
    ap.add_argument('--size', type=int, default=512, choices=[256, 512])
    ap.add_argument('--batch', type=int, default=4)
    a = ap.parse_args()
    models = os.path.join(HERE, 'models')
    if not os.path.exists(os.path.join(models, f'SadTalker_V0.0.2_{a.size}.safetensors')):
        print(json.dumps({'error': f'SadTalker {a.size} model is not installed in tools/sadtalker/models.'})); sys.exit(2)
    mapping = 'mapping_00109-model.pth.tar' if 'full' in a.preprocess else 'mapping_00229-model.pth.tar'
    if not os.path.exists(os.path.join(models, mapping)):
        print(json.dumps({'error': f'SadTalker needs {mapping} for the "{a.preprocess}" mode; it is not installed.'})); sys.exit(2)
    shim()
    work = tempfile.mkdtemp(prefix='sadtalker-')
    t0 = time.time()
    argv = ['inference.py', '--driven_audio', os.path.abspath(a.audio), '--source_image', os.path.abspath(a.image),
            '--checkpoint_dir', models, '--result_dir', work, '--preprocess', a.preprocess, '--size', str(a.size),
            '--pose_style', str(max(0, min(45, a.pose))), '--expression_scale', str(a.expression),
            '--batch_size', str(a.batch), '--cpu']
    if a.still:
        argv.append('--still')
    cwd = os.getcwd()
    try:
        os.chdir(SOURCE)
        sys.path.insert(0, SOURCE)
        # NumPy >= 1.24 refuses np.array([w0, h0, s, t[0], t[1]]) when t[0] is a 1-element array (face3d preprocess.align_img):
        # POS() returns the translation flattened to plain numbers, which align_img and resize_n_crop_img both accept.
        import numpy as np
        import src.face3d.util.preprocess as face_pre
        pos = face_pre.POS
        face_pre.POS = lambda xp, x: (lambda t, s: (np.asarray(t, dtype=np.float64).reshape(-1), np.float64(np.asarray(s).reshape(-1)[0])))(*pos(xp, x))
        sys.argv = argv
        runpy.run_path(os.path.join(SOURCE, 'inference.py'), run_name='__main__')
    finally:
        os.chdir(cwd)
    made = sorted(glob.glob(os.path.join(work, '*.mp4')), key=os.path.getmtime)
    if not made:
        print(json.dumps({'error': 'SadTalker finished without a video (no face found in the picture?).'})); sys.exit(3)
    tmp = a.out + '.part.mp4'
    shutil.move(made[-1], tmp)
    os.replace(tmp, a.out)
    shutil.rmtree(work, ignore_errors=True)
    print(json.dumps({'ok': True, 'elapsed': round(time.time() - t0, 1)}))


if __name__ == '__main__':
    main()
