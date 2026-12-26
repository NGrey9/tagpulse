FROM mcr.microsoft.com/playwright/python:v1.58.0-noble

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
RUN mkdir -p /app/data

ENV TAGPULSE_DB_PATH=/app/data/tagpulse.db
ENV TAGPULSE_ENV=production
ENV TAGPULSE_BLOCK_PRIVATE_URLS=1
EXPOSE 8787

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8787"]
