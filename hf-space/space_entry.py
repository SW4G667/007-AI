from app import app, init_db
import uvicorn

if __name__ == "__main__":
    init_db()
    uvicorn.run(app, host="0.0.0.0", port=7860)
