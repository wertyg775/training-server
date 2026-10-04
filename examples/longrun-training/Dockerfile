# Explicit baseline; verify CUDA compatibility against the host driver before use.
ARG BASE_IMAGE=pytorch/pytorch:2.7.1-cuda12.8-cudnn9-runtime
FROM ${BASE_IMAGE}
WORKDIR /app
COPY train.py /app/train.py
ENV PYTHONUNBUFFERED=1 GPU_JOB_OUTPUT_DIR=/output
CMD ["python", "/app/train.py", "--epochs", "120", "--pause", "3"]
