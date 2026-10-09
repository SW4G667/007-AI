FROM python:3.11-slim
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/data/hf-cache \
    TRANSFORMERS_CACHE=/data/hf-cache
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && playwright install --with-deps chromium
COPY . .
RUN mkdir -p /data /data/browser
ENV PORT=7860
EXPOSE 7860
CMD ["sh", "-c", "uvicorn main_v13:app --host 0.0.0.0 --port ${PORT:-7860}"]
