import spaces
import uvicorn

from app import app, init_db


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


if __name__ == "__main__":
    _zerogpu_startup()
    init_db()
    uvicorn.run(app, host="0.0.0.0", port=7860)
