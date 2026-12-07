FROM python:3.12.16-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64 AS dependencies
ENV OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1
WORKDIR /opt/penpal
COPY requirements.txt ./requirements.txt
RUN python -m pip install --disable-pip-version-check --no-cache-dir --only-binary=:all: --require-hashes -r requirements.txt
COPY runner.py container_entry.py ./

FROM dependencies AS verify
COPY test_runner.py ./test_runner.py
USER 65532:65532
RUN --network=none python -B test_runner.py

FROM dependencies AS production
USER 65532:65532
ENTRYPOINT ["python", "-I", "-B", "/opt/penpal/container_entry.py"]
