FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt pytest==8.3.4
RUN useradd -u 10001 -m easycab && mkdir -p /certs /data /creds && chown easycab:easycab /certs /data /creds
COPY . .
USER easycab
