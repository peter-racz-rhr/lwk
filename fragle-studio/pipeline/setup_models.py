"""Downloads the free Kokoro voice model (Apache-2.0, about 340 MB) into models/. Run once."""
import os, sys, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"
FILES = ["kokoro-v1.0.onnx", "voices-v1.0.bin"]


def main():
    out = os.path.join(ROOT, "models")
    os.makedirs(out, exist_ok=True)
    for name in FILES:
        dst = os.path.join(out, name)
        if os.path.isfile(dst) and os.path.getsize(dst) > 1_000_000:
            print(f"{name}: already there")
            continue
        print(f"Downloading {name} ...")

        def hook(blocks, size, total):
            if total > 0:
                sys.stdout.write(f"\r  {min(100, blocks * size * 100 // total)}%")
                sys.stdout.flush()
        urllib.request.urlretrieve(BASE + name, dst + ".part", hook)
        os.replace(dst + ".part", dst)
        print()
    print("Voice model ready.")


if __name__ == "__main__":
    main()
