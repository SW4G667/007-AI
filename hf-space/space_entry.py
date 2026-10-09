import os

import spaces
import uvicorn

import main_v12 as v12


@spaces.GPU(duration=10)
def gpu_diagnostic() -> dict:
    import torch

    return {
        "cuda_available": bool(torch.cuda.is_available()),
        "device": str(torch.cuda.get_device_name(0)) if torch.cuda.is_available() else "cpu",
    }


def _zerogpu_startup() -> None:
    try:
        from spaces.zero import startup as zero_startup
    except ImportError:
        return
    zero_startup()
    print("zerogpu: startup report sent", flush=True)


if __name__ == "__main__":
    v12.legacy.init_db()
    v12._ensure_schema()
    _zerogpu_startup()
    uvicorn.run(
        v12.app,
        host="0.0.0.0",
        port=int(os.environ.get("PORT", "7860")),
    )
